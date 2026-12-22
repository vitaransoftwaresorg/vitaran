import { prisma } from "../config/database.js";
import * as programRepository from "../repositories/program.repository.js";
import * as schoolRepository from "../repositories/school.repository.js";
import type { ResultSheetParams } from "../schemas/result.schema.js";
import { AppError } from "../utils/app-error.js";
import { downloadFileName } from "../utils/download-file-name.js";
import type { CellValue } from "../utils/excel.js";
import * as resultRepository from "../repositories/result.repository.js";
import {
  columnRole,
  foldRoll,
  maxFromLabel,
  numberCell,
  type RankPeerTotals,
  recomputeSheet,
  sheetTotals,
  SUBJECT_PAPER_MAX,
  subjectColumn,
} from "../utils/result-columns.js";
import { displaySectionName } from "../utils/section-label.js";
import { renderClassResultPdf } from "./class-result.pdf.js";
import { getObject } from "./object-storage.js";
import { loadTitleFont, loadVitaranLogo, rankCardsPdf, renderRankCard, type RankCardData } from "./rank-card.render.js";
import type { ContentActor } from "./content-access.js";
import { getResultSet, getResultSheet, rebindOrphanScansForMarkedRolls } from "./result.service.js";
import type { SchoolAccountDto } from "./school.service.js";

async function peerTotalsForRankCards(
  testNumber: number,
  classLevel: number,
  schoolId: string,
  excludeResultSetId: string,
): Promise<RankPeerTotals> {
  const sheets = await resultRepository.listSheetsForTestClass(testNumber, classLevel);
  const otherClassTotals: Array<number | null> = [];
  const otherOverallTotals: Array<number | null> = [];
  for (const sheet of sheets) {
    if (sheet.resultSet.id === excludeResultSetId) continue;
    const totals = sheetTotals(
      sheet.columns as string[],
      sheet.rows.map(({ values }) => values as CellValue[]),
    );
    otherOverallTotals.push(...totals);
    if (sheet.resultSet.schoolId === schoolId) otherClassTotals.push(...totals);
  }
  return { otherClassTotals, otherOverallTotals };
}

type OmrSubjects = Map<number, { right: number; wrong: number; blank: number }>;

const cellText = (value: CellValue | undefined) => (value == null ? "" : String(value).trim());

function scoreMap(
  columns: string[],
  subjectScores: unknown,
): OmrSubjects {
  const subjects: OmrSubjects = new Map();
  const scores = Array.isArray(subjectScores)
    ? (subjectScores as Array<{ subject: string; correct: number; wrong: number; blank: number }>)
    : [];
  for (const score of scores) {
    if (typeof score?.subject !== "string") continue;
    const column = subjectColumn(columns, score.subject);
    if (column >= 0) subjects.set(column, { right: score.correct, wrong: score.wrong, blank: score.blank });
  }
  return subjects;
}

/**
 * Saved OMR right / wrong / blank counts per subject column, keyed by roll.
 * A scan rebound onto a registration still counts when its answer key program
 * differs from this result set — otherwise the assigned rank card loses the OMR.
 */
async function omrCounts(
  filter: { schoolId: string; testNumber: number; classLevel: number; programCode: string | null },
  columns: string[],
) {
  const scans = await prisma.omScan.findMany({
    where: {
      schoolId: filter.schoolId,
      classLevel: filter.classLevel,
      answerKey: { testNumber: filter.testNumber },
    },
    select: {
      rollNo: true,
      testId: true,
      subjectScores: true,
      answerKey: { select: { programCode: true } },
    },
  });
  const byRoll = new Map<string, OmrSubjects>();
  const programMatched = new Set<string>();
  let testId = "";
  for (const scan of scans) {
    const roll = foldRoll(scan.rollNo);
    // Blank rolls are shared — never index OMR counts under "" for every student.
    if (!roll) continue;
    const matchesProgram =
      !filter.programCode || scan.answerKey.programCode === filter.programCode;
    if (programMatched.has(roll) && !matchesProgram) continue;
    if (matchesProgram) programMatched.add(roll);
    if (!testId || matchesProgram) testId = scan.testId;
    byRoll.set(roll, scoreMap(columns, scan.subjectScores));
  }
  return { byRoll, testId };
}

function rowHasRankMarks(row: CellValue[], roles: ReturnType<typeof columnRole>[]) {
  return roles.some(
    (role, index) =>
      (role === "subject" || role === "total") && numberCell(row[index]) != null,
  );
}

/**
 * Assign writes marks onto the chosen registration. Roster projection can still
 * hide that stored row. Put it back so the rank card is generated for that roll.
 */
async function withStoredMarkedRolls(
  resultSetId: string,
  classLevel: number,
  columns: string[],
  rows: CellValue[][],
) {
  const stored = await resultRepository.findResultSheet({ resultSetId, classLevel });
  if (!stored) return rows;
  const storedColumns = Array.isArray(stored.columns) ? (stored.columns as string[]) : [];
  const roles = columns.map(columnRole);
  const rollCol = roles.indexOf("roll");
  if (rollCol < 0 || storedColumns.length === 0) return rows;
  const align = (values: CellValue[]) =>
    columns.map((label, index) => {
      const storedAt = storedColumns.indexOf(label);
      if (storedAt >= 0) return values[storedAt] ?? null;
      return values[index] ?? null;
    });
  const present = new Set(rows.map((row) => foldRoll(row[rollCol])).filter(Boolean));
  const extra: CellValue[][] = [];
  for (const { values } of stored.rows) {
    const row = align((Array.isArray(values) ? values : []) as CellValue[]);
    const roll = foldRoll(row[rollCol]);
    if (!roll || present.has(roll) || !rowHasRankMarks(row, roles)) continue;
    present.add(roll);
    extra.push(row);
  }
  return extra.length > 0 ? [...rows, ...extra] : rows;
}

type Viewer = ContentActor | SchoolAccountDto;

/** Rank card plus the student's real section name (names like "C.B.S.E" or "SPARK" stay intact). */
export type ClassCard = RankCardData & { section: string };

async function classCards(
  params: ResultSheetParams,
  viewer?: Viewer,
  options: { logos?: boolean } = {},
) {
  const wantLogos = options.logos !== false;
  const [resultSet, sheet] = await Promise.all([getResultSet(params.id, viewer), getResultSheet(params, viewer)]);
  await rebindOrphanScansForMarkedRolls({
    schoolId: resultSet.school.id,
    testNumber: resultSet.testNumber,
    classLevel: params.classLevel,
  });
  const peers = await peerTotalsForRankCards(
    resultSet.testNumber,
    params.classLevel,
    resultSet.school.id,
    resultSet.id,
  );
  const columns = sheet.columns;
  // Recompute with peer totals so class / overall ranks match the results table.
  // Include a stored assigned row the roster projection did not surface.
  const markedRows = await withStoredMarkedRolls(
    params.id,
    params.classLevel,
    columns,
    sheet.rows as CellValue[][],
  );
  const rows = recomputeSheet(columns, markedRows, params.classLevel, peers);
  const roles = columns.map(columnRole);
  const at = (role: NonNullable<ReturnType<typeof columnRole>>) => roles.indexOf(role);
  const subjectCols = roles.flatMap((role, index) => (role === "subject" ? [index] : []));
  const totalCol = at("total");
  const paperSubjects = subjectCols.map((index) => ({
    index,
    label: columns[index]!.replace(/\s*\(.*\)\s*$/, "").trim(),
    max: maxFromLabel(columns[index]!) ?? SUBJECT_PAPER_MAX,
  }));
  const classTotalMax =
    (totalCol >= 0 ? maxFromLabel(columns[totalCol]!) : null) ??
    (paperSubjects.reduce((sum, row) => sum + (row.max ?? 0), 0) || null);
  const programName =
    resultSet.programName ||
    (resultSet.programCode ? (await programRepository.findProgramByCode(resultSet.programCode))?.name : null) ||
    resultSet.programCode ||
    "";
  const [omr, logo] = await Promise.all([
    omrCounts(
      {
        schoolId: resultSet.school.id,
        testNumber: resultSet.testNumber,
        classLevel: params.classLevel,
        programCode: resultSet.programCode,
      },
      columns,
    ),
    wantLogos ? schoolRepository.findSchoolLogo(resultSet.school.id) : null,
  ]);
  const vitaran = wantLogos && logo?.useVitaranBranding !== false ? await loadVitaranLogo() : null;

  // Each class has its own answer key, so its saved OMRs name the right test ID; the set's ID
  // (or the "T-<n>" placeholder of manual sets) is only a fallback.
  const testId = omr.testId || (/^T-\d+$/i.test(resultSet.testId) ? "" : resultSet.testId);
  const cards = rows.map((row): ClassCard => {
    const roll = cellText(row[at("roll")]);
    const counts = omr.byRoll.get(foldRoll(roll));
    const classCell = cellText(row[at("class")]);
    const sectionCell = cellText(row[at("section")]);
    // Null subject cells = not on this student’s exam pattern (e.g. PCB skips Maths).
    const subjects = paperSubjects
      .map((paper) => ({
        label: paper.label,
        marks: numberCell(row[paper.index]),
        max: paper.max,
        ...counts?.get(paper.index),
      }))
      .filter((subject) => subject.marks != null);
    const totalMax =
      subjects.reduce((sum, subject) => sum + (subject.max ?? SUBJECT_PAPER_MAX), 0) || classTotalMax;
    const total =
      subjects.length > 0
        ? subjects.reduce((sum, subject) => sum + (subject.marks ?? 0), 0)
        : numberCell(row[totalCol]);
    const percentage =
      total != null && totalMax && totalMax > 0
        ? Math.round((total / totalMax) * 10000) / 100
        : numberCell(row[at("percentage")]);
    return {
      schoolName: resultSet.school.name,
      programName: programName === resultSet.school.name ? `Class ${params.classLevel}` : programName,
      testNumber: resultSet.testNumber,
      testId,
      student: {
        name: cellText(row[at("name")]) || "Student",
        rollNo: roll,
        classLabel: classLabelForSection(classCell, sectionCell, params.classLevel),
      },
      section: sectionOfRow(classCell, sectionCell, params.classLevel),
      subjects,
      paperMarks: paperSubjects.map((paper) => numberCell(row[paper.index])),
      total,
      totalMax,
      percentage,
      classRank: numberCell(row[at("classRank")]),
      sectionRank: numberCell(row[at("sectionRank")]),
      overallRank: numberCell(row[at("overallRank")]),
    };
  });
  const logos = {
    vitaran,
    school: logo?.logoData ? await getObject(logo.logoData) : null,
  };
  return { cards, logos, resultSet, paperSubjects, classTotalMax };
}

/** One student's card (by roll number) or the whole class in rank order; portals only see their own sheet. */
export async function getRankCards(
  params: ResultSheetParams,
  options: { roll?: string; format: "pdf" | "jpg" },
  viewer?: Viewer,
) {
  const { cards, logos, resultSet } = await classCards(params, viewer);
  const withMarks = cards.filter((card) => card.total != null || card.subjects.some((row) => row.marks != null));
  let picked = options.roll
    ? withMarks.filter((card) => foldRoll(card.student.rollNo) === foldRoll(options.roll))
    : withMarks;
  let cardLogos = logos;
  let cardSet = resultSet;
  // Class results merge every program sheet, but the rank-card link carries one set id.
  // If Assign stored the marks on a sibling program sheet, look there before giving up.
  if (!picked.length && options.roll) {
    const sheets = await resultRepository.listSheetsForTestClass(resultSet.testNumber, params.classLevel);
    for (const sheet of sheets) {
      if (sheet.resultSet.schoolId !== resultSet.school.id || sheet.resultSet.id === resultSet.id) continue;
      try {
        const sibling = await classCards({ id: sheet.resultSet.id, classLevel: params.classLevel }, viewer);
        const match = sibling.cards.filter(
          (card) =>
            (card.total != null || card.subjects.some((row) => row.marks != null)) &&
            foldRoll(card.student.rollNo) === foldRoll(options.roll),
        );
        if (match.length) {
          picked = match;
          cardLogos = sibling.logos;
          cardSet = sibling.resultSet;
          break;
        }
      } catch (error) {
        if (!(error instanceof AppError) || error.statusCode !== 404) throw error;
      }
    }
  }
  if (!picked.length) {
    throw new AppError(404, options.roll ? "No result saved for this student yet" : "No results saved for this class yet");
  }
  const logosForCard = cardLogos;
  const schoolName = picked[0]!.schoolName;
  const programName = picked[0]!.programName;
  const testId = picked[0]!.testId;
  const fileName = options.roll
    ? downloadFileName(
        [
          "Report-Card",
          schoolName,
          programName,
          `Class-${params.classLevel}`,
          `Test-${cardSet.testNumber}`,
          testId,
          picked[0]!.student.name,
          picked[0]!.student.rollNo,
        ],
        options.format === "jpg" ? "jpg" : "pdf",
      )
    : downloadFileName(
        [
          "Report-Cards",
          schoolName,
          programName,
          `Class-${params.classLevel}`,
          `Test-${cardSet.testNumber}`,
          testId,
        ],
        "pdf",
      );
  if (options.format === "jpg") {
    return { data: await renderRankCard(picked[0]!, logosForCard), fileName, type: "image/jpeg" };
  }
  const images: Buffer[] = [];
  for (const card of picked) images.push(await renderRankCard(card, logosForCard));
  return {
    data: await rankCardsPdf(images, fileName.replace(/\.pdf$/i, ""), Boolean(logosForCard.vitaran)),
    fileName,
    type: "application/pdf",
  };
}

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/**
 * Section order for exports: A, B, C… for letter sections; named sections (SPARK, C.B.S.E)
 * follow registration order (…6101 = first section, …6201 = second).
 * `numbered` = name order differs, so file names need a 01-, 02- prefix to list in order.
 */
export function orderSections(cards: ClassCard[]) {
  const firstRoll = new Map<string, string>();
  for (const card of cards) {
    const roll = foldRoll(card.student.rollNo);
    const prev = firstRoll.get(card.section);
    if (prev === undefined || (roll && (!prev || naturalCompare(roll, prev) < 0))) {
      firstRoll.set(card.section, roll);
    }
  }
  const names = [...firstRoll.keys()];
  const byName = [...names].sort(naturalCompare);
  if (names.every((name) => /^[A-Z]$/i.test(name))) return { sections: byName, numbered: false };
  const sections = [...names].sort((a, b) => {
    const ra = firstRoll.get(a)!;
    const rb = firstRoll.get(b)!;
    if (ra && rb && ra !== rb) return naturalCompare(ra, rb);
    if (!ra !== !rb) return ra ? -1 : 1;
    return naturalCompare(a, b);
  });
  return { sections, numbered: sections.some((name, index) => name !== byName[index]) };
}

function mostCommon(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/**
 * Program + Test ID for a group of cards. Sections can sit on different programs
 * (6-A New Advanced, 6-B New Integrated), so never take them from the class's first card.
 * A whole class lists every program: "New Advanced / New Integrated".
 */
export function programFacts(
  cards: ClassCard[],
  options: { joinAll?: boolean } = {},
): { programName: string; testId: string } {
  if (!options.joinAll) {
    return {
      programName: mostCommon(cards.map((card) => card.programName.trim())),
      testId: mostCommon(cards.map((card) => card.testId.trim())),
    };
  }
  // Section order (A's program first), each section's own program / Test ID.
  const perSection = orderSections(cards).sections.map((section) =>
    programFacts(cards.filter((card) => card.section === section)),
  );
  const unique = (list: string[]) => [...new Set(list.filter(Boolean))].join(" / ");
  return {
    programName: unique(perSection.map((row) => row.programName)),
    testId: unique(perSection.map((row) => row.testId)),
  };
}

export function cardHasMarks(card: RankCardData) {
  return card.total != null || card.subjects.some((row) => row.marks != null);
}

/** Section column wins; else strip the class number from "6A" / "6-SPARK" / "6 C.B.S.E". Blank = A. */
function sectionOfRow(classCell: string, sectionCell: string, classLevel: number) {
  if (sectionCell.trim()) return displaySectionName(sectionCell);
  const raw = classCell.trim().toUpperCase();
  const rest = raw.replace(new RegExp(`^(CLASS\\s*)?${classLevel}(?!\\d)\\s*[-–]?\\s*`), "").trim();
  return displaySectionName(rest);
}

/** Class cell "6" plus section column "A" must stay section A, not a nameless class. */
function classLabelForSection(classCell: string, sectionCell: string, classLevel: number) {
  const section = displaySectionName(sectionCell);
  const raw = classCell.trim().toUpperCase().replace(/\s+/g, "");
  if (!raw || new RegExp(`^${classLevel}$`).test(raw)) return `${classLevel}${section}`;
  return classCell.trim();
}

/**
 * The open result set is one program. The class table merges every program,
 * so a section that lives on another program sheet has to be included here too.
 */
/** `logos: false` for Excel exports — skips loading branding images from storage. */
export async function cardsForWholeClass(
  params: ResultSheetParams,
  viewer?: Viewer,
  options: { logos?: boolean } = {},
) {
  const primary = await classCards(params, viewer, options);
  const sheets = await resultRepository.listSheetsForTestClass(
    primary.resultSet.testNumber,
    params.classLevel,
  );
  const cards = [...primary.cards];
  const seen = new Map<string, number>();
  cards.forEach((card, index) => {
    const roll = foldRoll(card.student.rollNo);
    if (roll) seen.set(roll, index);
  });
  for (const sheet of sheets) {
    if (sheet.resultSet.schoolId !== primary.resultSet.school.id || sheet.resultSet.id === primary.resultSet.id) {
      continue;
    }
    try {
      const sibling = await classCards(
        { id: sheet.resultSet.id, classLevel: params.classLevel },
        viewer,
        options,
      );
      for (const card of sibling.cards) {
        const roll = foldRoll(card.student.rollNo);
        const at = roll ? seen.get(roll) : undefined;
        if (at !== undefined) {
          // Marks saved on another program sheet beat an empty roster seat for the same reg.
          if (!cardHasMarks(cards[at]!) && cardHasMarks(card)) cards[at] = card;
          continue;
        }
        if (roll) seen.set(roll, cards.length);
        cards.push(card);
      }
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode !== 404) throw error;
    }
  }
  return { ...primary, cards };
}

/** The class result in rank order as one printable PDF, for the school notice board. */
export async function getClassResultPdf(params: ResultSheetParams, viewer?: Viewer) {
  const [{ cards, logos, resultSet, paperSubjects, classTotalMax }, titleFont] = await Promise.all([
    cardsForWholeClass(params, viewer),
    loadTitleFont(),
  ]);
  const withMarks = cards.filter((card) => card.total != null || card.subjects.some((row) => row.marks != null));
  if (!withMarks.length) throw new AppError(404, "No results saved for this class yet");
  const first = withMarks[0]!;
  const facts = programFacts(withMarks, { joinAll: true });
  const data = await renderClassResultPdf(
    {
      schoolName: first.schoolName,
      programName: facts.programName,
      classLevel: params.classLevel,
      testNumber: first.testNumber,
      testId: facts.testId,
      // Class sheet keeps every paper subject; per-student gaps show as "-".
      subjects: paperSubjects.map((subject) => ({ label: subject.label, max: subject.max })),
      totalMax: classTotalMax,
      rows: withMarks.map((card) => ({
        rank: card.classRank,
        sectionRank: card.sectionRank,
        rollNo: card.student.rollNo,
        name: card.student.name,
        classLabel: card.student.classLabel,
        marks: card.paperMarks ?? paperSubjects.map(() => null),
        total: card.total,
        totalMax: card.totalMax,
        percentage: card.percentage,
      })),
    },
    { vitaran: logos.vitaran, school: logos.school, titleFont },
  );
  return {
    data,
    fileName: downloadFileName(
      [
        "Results",
        first.schoolName,
        facts.programName,
        `Class-${params.classLevel}`,
        `Test-${resultSet.testNumber}`,
        facts.testId,
      ],
      "pdf",
    ),
    type: "application/pdf",
  };
}

/**
 * One PDF per section in a zip — e.g. School-Class-6-Test-5-section-results.zip with
 *   School-Class-6-A-Test-5-results.pdf
 *   School-Class-6-B-Test-5-results.pdf
 * Ranks inside each file use section rank.
 */
export async function getClassResultPdfBySection(params: ResultSheetParams, viewer?: Viewer) {
  const [{ cards, logos, resultSet, paperSubjects, classTotalMax }, titleFont] = await Promise.all([
    cardsForWholeClass(params, viewer),
    loadTitleFont(),
  ]);
  const withMarks = cards.filter((card) => card.total != null || card.subjects.some((row) => row.marks != null));
  if (!withMarks.length) throw new AppError(404, "No results saved for this class yet");

  const bySection = new Map<string, typeof withMarks>();
  for (const card of withMarks) {
    const key = card.section;
    const list = bySection.get(key) ?? [];
    list.push(card);
    bySection.set(key, list);
  }

  const { sections, numbered } = orderSections(withMarks);
  const first = withMarks[0]!;
  const testTag = `Test-${resultSet.testNumber}`;
  // e.g. Krishnaveni-Talent-School-Class-6-Test-4-section-results.zip
  const zipName = downloadFileName(
    [first.schoolName, `Class-${params.classLevel}`, testTag, "section-results"],
    "zip",
  );

  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();

  const subjects = paperSubjects.map((subject) => ({ label: subject.label, max: subject.max }));
  const assets = { vitaran: logos.vitaran, school: logos.school, titleFont };

  for (const [position, section] of sections.entries()) {
    const sectionCards = (bySection.get(section) ?? []).slice().sort((a, b) => {
      const ra = a.sectionRank ?? a.classRank ?? 9999;
      const rb = b.sectionRank ?? b.classRank ?? 9999;
      if (ra !== rb) return ra - rb;
      return (b.total ?? 0) - (a.total ?? 0);
    });
    const facts = programFacts(sectionCards);
    const pdf = await renderClassResultPdf(
      {
        schoolName: first.schoolName,
        programName: facts.programName,
        classLevel: params.classLevel,
        testNumber: first.testNumber,
        testId: facts.testId,
        sectionLabel: section,
        subjects,
        totalMax: classTotalMax,
        rows: sectionCards.map((card) => ({
          rank: card.sectionRank ?? card.classRank,
          sectionRank: card.sectionRank,
          rollNo: card.student.rollNo,
          name: card.student.name,
          classLabel: card.student.classLabel,
          marks: card.paperMarks ?? paperSubjects.map(() => null),
          total: card.total,
          totalMax: card.totalMax,
          percentage: card.percentage,
        })),
      },
      assets,
    );
    // e.g. Krishnaveni-Talent-School-Class-6-A-Test-4-results.pdf
    const fileName = downloadFileName(
      [
        numbered ? String(position + 1).padStart(2, "0") : null,
        first.schoolName,
        `Class-${params.classLevel}`,
        section,
        testTag,
        "results",
      ],
      "pdf",
    );
    zip.file(fileName, pdf);
  }

  return {
    data: Buffer.from(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })),
    fileName: zipName,
    type: "application/zip",
  };
}
