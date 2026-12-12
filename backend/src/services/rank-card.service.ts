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
import { renderClassResultPdf } from "./class-result.pdf.js";
import { getObject } from "./object-storage.js";
import { loadTitleFont, loadVitaranLogo, rankCardsPdf, renderRankCard, type RankCardData } from "./rank-card.render.js";
import type { ContentActor } from "./content-access.js";
import { getResultSet, getResultSheet } from "./result.service.js";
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

/** Saved OMR right / wrong / blank counts per subject column, keyed by roll number. */
async function omrCounts(
  filter: { schoolId: string; testNumber: number; classLevel: number; programCode: string | null },
  columns: string[],
) {
  const scans = await prisma.omScan.findMany({
    where: {
      schoolId: filter.schoolId,
      classLevel: filter.classLevel,
      answerKey: { testNumber: filter.testNumber, ...(filter.programCode ? { programCode: filter.programCode } : {}) },
    },
    select: { rollNo: true, testId: true, subjectScores: true },
  });
  const byRoll = new Map<string, OmrSubjects>();
  for (const scan of scans) {
    const subjects: OmrSubjects = new Map();
    const scores = Array.isArray(scan.subjectScores)
      ? (scan.subjectScores as Array<{ subject: string; correct: number; wrong: number; blank: number }>)
      : [];
    for (const score of scores) {
      if (typeof score?.subject !== "string") continue;
      const column = subjectColumn(columns, score.subject);
      if (column >= 0) subjects.set(column, { right: score.correct, wrong: score.wrong, blank: score.blank });
    }
    const roll = foldRoll(scan.rollNo);
    // Blank rolls are shared — never index OMR counts under "" for every student.
    if (!roll) continue;
    byRoll.set(roll, subjects);
  }
  return { byRoll, testId: scans[0]?.testId ?? "" };
}

type Viewer = ContentActor | SchoolAccountDto;

async function classCards(params: ResultSheetParams, viewer?: Viewer) {
  const [resultSet, sheet] = await Promise.all([getResultSet(params.id, viewer), getResultSheet(params, viewer)]);
  const peers = await peerTotalsForRankCards(
    resultSet.testNumber,
    params.classLevel,
    resultSet.school.id,
    resultSet.id,
  );
  const columns = sheet.columns;
  // Recompute with peer totals so class / overall ranks match the results table.
  const rows = recomputeSheet(columns, sheet.rows as CellValue[][], params.classLevel, peers);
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
    schoolRepository.findSchoolLogo(resultSet.school.id),
  ]);
  const vitaran = logo?.useVitaranBranding !== false ? await loadVitaranLogo() : null;

  // Each class has its own answer key, so its saved OMRs name the right test ID; the set's ID
  // (or the "T-<n>" placeholder of manual sets) is only a fallback.
  const testId = omr.testId || (/^T-\d+$/i.test(resultSet.testId) ? "" : resultSet.testId);
  const cards = rows.map((row): RankCardData => {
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
        classLabel: classCell || `${params.classLevel}${sectionCell}`,
      },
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
  const picked = options.roll
    ? withMarks.filter((card) => foldRoll(card.student.rollNo) === foldRoll(options.roll))
    : withMarks;
  if (!picked.length) {
    throw new AppError(404, options.roll ? "No result saved for this student yet" : "No results saved for this class yet");
  }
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
          `Test-${resultSet.testNumber}`,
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
          `Test-${resultSet.testNumber}`,
          testId,
        ],
        "pdf",
      );
  if (options.format === "jpg") {
    return { data: await renderRankCard(picked[0]!, logos), fileName, type: "image/jpeg" };
  }
  const images: Buffer[] = [];
  for (const card of picked) images.push(await renderRankCard(card, logos));
  return {
    data: await rankCardsPdf(images, fileName.replace(/\.pdf$/i, ""), Boolean(logos.vitaran)),
    fileName,
    type: "application/pdf",
  };
}

/** Section letter/name from a class cell like "6A" / "A" / "6-A". */
function sectionKeyFromClassLabel(classLabel: string, classLevel: number) {
  const raw = classLabel.trim().toUpperCase().replace(/\s+/g, "");
  if (!raw) return "A";
  const dashed = raw.match(new RegExp(`^${classLevel}[-–]?([A-Z0-9]+)$`));
  if (dashed?.[1]) return dashed[1];
  if (/^[A-Z]+$/.test(raw)) return raw;
  const trailing = raw.match(/([A-Z]+)$/);
  return trailing?.[1] || raw;
}

/** The class result in rank order as one printable PDF, for the school notice board. */
export async function getClassResultPdf(params: ResultSheetParams, viewer?: Viewer) {
  const [{ cards, logos, resultSet, paperSubjects, classTotalMax }, titleFont] = await Promise.all([
    classCards(params, viewer),
    loadTitleFont(),
  ]);
  const withMarks = cards.filter((card) => card.total != null || card.subjects.some((row) => row.marks != null));
  if (!withMarks.length) throw new AppError(404, "No results saved for this class yet");
  const first = withMarks[0]!;
  const data = await renderClassResultPdf(
    {
      schoolName: first.schoolName,
      programName: first.programName,
      classLevel: params.classLevel,
      testNumber: first.testNumber,
      testId: first.testId,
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
        first.programName,
        `Class-${params.classLevel}`,
        `Test-${resultSet.testNumber}`,
        first.testId,
      ],
      "pdf",
    ),
    type: "application/pdf",
  };
}

/**
 * One PDF per section in a folder zip — e.g.
 * schoolname-t5-class-6-results/
 *   schoolname-t5-class-6A-results.pdf
 *   schoolname-t5-class-6B-results.pdf
 * Ranks inside each file use section rank.
 */
export async function getClassResultPdfBySection(params: ResultSheetParams, viewer?: Viewer) {
  const [{ cards, logos, resultSet, paperSubjects, classTotalMax }, titleFont] = await Promise.all([
    classCards(params, viewer),
    loadTitleFont(),
  ]);
  const withMarks = cards.filter((card) => card.total != null || card.subjects.some((row) => row.marks != null));
  if (!withMarks.length) throw new AppError(404, "No results saved for this class yet");

  const bySection = new Map<string, typeof withMarks>();
  for (const card of withMarks) {
    const key = sectionKeyFromClassLabel(card.student.classLabel, params.classLevel);
    const list = bySection.get(key) ?? [];
    list.push(card);
    bySection.set(key, list);
  }

  const sections = [...bySection.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const first = withMarks[0]!;
  const testTag = `t${resultSet.testNumber}`;
  const folderName = downloadFileName(
    [first.schoolName, testTag, `class-${params.classLevel}`, "results"],
    "zip",
  ).replace(/\.zip$/i, "");

  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const folder = zip.folder(folderName);
  if (!folder) throw new AppError(500, "Could not build section result download");

  const subjects = paperSubjects.map((subject) => ({ label: subject.label, max: subject.max }));
  const assets = { vitaran: logos.vitaran, school: logos.school, titleFont };

  for (const section of sections) {
    const sectionCards = (bySection.get(section) ?? []).slice().sort((a, b) => {
      const ra = a.sectionRank ?? a.classRank ?? 9999;
      const rb = b.sectionRank ?? b.classRank ?? 9999;
      if (ra !== rb) return ra - rb;
      return (b.total ?? 0) - (a.total ?? 0);
    });
    const pdf = await renderClassResultPdf(
      {
        schoolName: first.schoolName,
        programName: first.programName,
        classLevel: params.classLevel,
        testNumber: first.testNumber,
        testId: first.testId,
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
    // e.g. Krishnaveni-Talent-School-ACHAMPET-t4-class-6A-results.pdf
    const fileName = downloadFileName(
      [first.schoolName, testTag, `class-${params.classLevel}${section}`, "results"],
      "pdf",
    );
    folder.file(fileName, pdf);
  }

  return {
    data: Buffer.from(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })),
    fileName: `${folderName}.zip`,
    type: "application/zip",
  };
}
