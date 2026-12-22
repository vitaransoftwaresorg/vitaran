import ExcelJS from "exceljs";
import { prisma } from "../config/database.js";
import { StudentStatus } from "../generated/prisma/enums.js";
import type { ResultSheetParams } from "../schemas/result.schema.js";
import { AppError } from "../utils/app-error.js";
import { downloadFileName } from "../utils/download-file-name.js";
import { foldRoll } from "../utils/result-columns.js";
import type { ContentActor } from "./content-access.js";
import {
  cardHasMarks,
  cardsForWholeClass,
  orderSections,
  programFacts,
  type ClassCard,
} from "./rank-card.service.js";
import type { SchoolAccountDto } from "./school.service.js";

type Viewer = ContentActor | SchoolAccountDto;
type Cell = string | number | null;

const BRAND = "FF1E3A8A";
const WHITE = "FFFFFFFF";
const THIN = { style: "thin" as const, color: { argb: "FFCBD5E1" } };
const BORDER = { top: THIN, left: THIN, bottom: THIN, right: THIN };

const naturalSort = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Negative-marking papers store thirds (90.667); sheets show at most 2 decimals. */
const round2 = (value: number | null | undefined) =>
  value == null ? null : Math.round(value * 100) / 100;

/** Marks + message sheet: 90.667 → 91 (tiny float noise like 48.0000001 stays 48). */
const ceilMark = (value: number | null | undefined) =>
  value == null ? null : Math.ceil(value - 1e-9);

/** "MATHS" → "Maths" (template headers). */
const titleCase = (value: string) =>
  value.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

/** Excel sheet names: max 31 chars, no []:*?/\ characters. */
function sheetName(value: string, used: Set<string>) {
  const base = value.replace(/[[\]:*?/\\]/g, "-").slice(0, 31) || "Sheet";
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) {
    name = `${base.slice(0, 27)} (${n})`;
  }
  used.add(name.toLowerCase());
  return name;
}

type SheetSpec = {
  name: string;
  title: string;
  headers: string[];
  widths: number[];
  /** Header labels whose cells sit left-aligned (names, messages). */
  leftAligned?: string[];
  rows: Cell[][];
};

function addStyledSheet(workbook: ExcelJS.Workbook, spec: SheetSpec, used: Set<string>) {
  const sheet = workbook.addWorksheet(sheetName(spec.name, used), {
    views: [{ state: "frozen", ySplit: 2 }],
  });
  const width = spec.headers.length;
  sheet.addRow([spec.title]);
  sheet.mergeCells(1, 1, 1, width);
  const title = sheet.getCell(1, 1);
  title.font = { bold: true, size: 13, color: { argb: BRAND } };
  title.alignment = { vertical: "middle" };
  sheet.getRow(1).height = 22;

  const header = sheet.addRow(spec.headers);
  header.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: WHITE } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BRAND } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = BORDER;
  });

  const left = new Set(
    (spec.leftAligned ?? []).map((label) => spec.headers.indexOf(label) + 1).filter((col) => col > 0),
  );
  for (const values of spec.rows) {
    const row = sheet.addRow(values);
    for (let col = 1; col <= width; col += 1) {
      const cell = row.getCell(col);
      cell.border = BORDER;
      cell.alignment = { horizontal: left.has(col) ? "left" : "center", vertical: "middle" };
    }
  }
  spec.widths.forEach((w, index) => {
    sheet.getColumn(index + 1).width = w;
  });
  if (spec.rows.length > 0) {
    sheet.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2 + spec.rows.length, column: width } };
  }
  return sheet;
}

async function workbookBuffer(workbook: ExcelJS.Workbook) {
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** Sections in A, B, C / registration order; `prefix` is "01", "02"… when names alone would misorder files. */
function groupBySection(cards: ClassCard[]) {
  const map = new Map<string, ClassCard[]>();
  for (const card of cards) {
    const list = map.get(card.section) ?? [];
    list.push(card);
    map.set(card.section, list);
  }
  const { sections, numbered } = orderSections(cards);
  return sections.map((section, index) => ({
    section,
    cards: map.get(section)!,
    prefix: numbered ? String(index + 1).padStart(2, "0") : null,
  }));
}

const byRank = (rankOf: (card: ClassCard) => number | null) => (a: ClassCard, b: ClassCard) => {
  const ra = rankOf(a) ?? 9999;
  const rb = rankOf(b) ?? 9999;
  if (ra !== rb) return ra - rb;
  return (b.total ?? 0) - (a.total ?? 0);
};

/* ------------------------------------------------------------------ */
/* Results Excel (admin / school / teacher)                            */
/* ------------------------------------------------------------------ */

async function rankedClass(params: ResultSheetParams, viewer?: Viewer) {
  const data = await cardsForWholeClass(params, viewer, { logos: false });
  const withMarks = data.cards.filter(cardHasMarks);
  if (!withMarks.length) throw new AppError(404, "No results saved for this class yet");
  return { ...data, withMarks, first: withMarks[0]! };
}

type Ranked = Awaited<ReturnType<typeof rankedClass>>;

function resultSheetSpec(
  data: Ranked,
  cards: ClassCard[],
  label: string,
  scope: "class" | "section",
): SheetSpec {
  const subjects = data.paperSubjects.map((paper) =>
    paper.max != null ? `${paper.label} (${paper.max})` : paper.label,
  );
  const headers = [
    "S.No",
    "Class Rank",
    "Sec Rank",
    "Reg No",
    "Student Name",
    "Class-Sec",
    "Program",
    ...subjects,
    data.classTotalMax != null ? `Total (${data.classTotalMax})` : "Total",
    "Percentage",
  ];
  const rows = cards.map((card, index): Cell[] => [
    index + 1,
    card.classRank,
    card.sectionRank,
    card.student.rollNo || null,
    card.student.name,
    card.student.classLabel,
    card.programName || null,
    ...(card.paperMarks ?? data.paperSubjects.map(() => null)).map((marks) => round2(marks) ?? "-"),
    round2(card.total),
    card.percentage != null ? `${card.percentage}%` : null,
  ]);
  const { first } = data;
  const facts = programFacts(cards, { joinAll: scope === "class" });
  return {
    name: label,
    title: [first.schoolName, facts.programName, label, `Test ${first.testNumber}`, facts.testId ? `Test ID ${facts.testId}` : null]
      .filter(Boolean)
      .join("  |  "),
    headers,
    widths: [6, 8, 8, 11, 30, 11, 16, ...subjects.map(() => 12), 11, 11],
    leftAligned: ["Student Name"],
    rows,
  };
}

/** Whole class in class-rank order, one sheet. */
export async function getClassResultExcel(params: ResultSheetParams, viewer?: Viewer) {
  const data = await rankedClass(params, viewer);
  const cards = data.withMarks.slice().sort(byRank((card) => card.classRank));
  const workbook = new ExcelJS.Workbook();
  addStyledSheet(workbook, resultSheetSpec(data, cards, `Class ${params.classLevel}`, "class"), new Set());
  const facts = programFacts(cards, { joinAll: true });
  return {
    data: await workbookBuffer(workbook),
    fileName: downloadFileName(
      ["Results", data.first.schoolName, facts.programName, `Class-${params.classLevel}`, `Test-${data.resultSet.testNumber}`, facts.testId],
      "xlsx",
    ),
  };
}

/** One .xlsx per section (section-rank order) in one zip, same naming as the section PDFs. */
export async function getClassSectionResultExcels(params: ResultSheetParams, viewer?: Viewer) {
  const data = await rankedClass(params, viewer);
  const testTag = `Test-${data.resultSet.testNumber}`;
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();

  for (const { section, cards, prefix } of groupBySection(data.withMarks)) {
    const ranked = cards.slice().sort(byRank((card) => card.sectionRank ?? card.classRank));
    const workbook = new ExcelJS.Workbook();
    addStyledSheet(
      workbook,
      resultSheetSpec(data, ranked, `Class ${params.classLevel}-${section}`, "section"),
      new Set(),
    );
    zip.file(
      downloadFileName(
        [prefix, data.first.schoolName, `Class-${params.classLevel}`, section, testTag, "results"],
        "xlsx",
      ),
      await workbookBuffer(workbook),
    );
  }
  return {
    data: Buffer.from(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })),
    fileName: downloadFileName(
      [data.first.schoolName, `Class-${params.classLevel}`, testTag, "section-results-excel"],
      "zip",
    ),
    type: "application/zip",
  };
}

/* ------------------------------------------------------------------ */
/* Marks + message Excel (admin only)                                  */
/* ------------------------------------------------------------------ */

function formatExamDate(date: Date) {
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${date.getUTCFullYear()}`;
}

/** "Maths" → M, "Physics" → P; two letters when the first letter is already taken. */
function subjectInitials(labels: string[]) {
  const used = new Set<string>();
  return labels.map((label) => {
    const clean = label.replace(/[^A-Za-z]/g, "").toUpperCase() || "S";
    let short = clean.slice(0, 1);
    if (used.has(short)) short = clean.slice(0, 2);
    used.add(short);
    return short;
  });
}

/**
 * Admin SMS sheet for one class: every roster student (absent included), parent contact,
 * Test ID, exam date, marks per subject, total, percentage and a ready-to-send message.
 * "Class N" sheet has the whole class; each section also gets its own sheet.
 */
export async function getClassMarksMessageExcel(params: ResultSheetParams) {
  const data = await cardsForWholeClass(params, undefined, { logos: false });
  const { cards, resultSet, paperSubjects } = data;
  if (!cards.length) throw new AppError(404, "No students in this class yet");
  const schoolId = resultSet.school.id;

  const [students, scans] = await Promise.all([
    prisma.student.findMany({
      where: { schoolId, classLevel: params.classLevel, status: StudentStatus.ACTIVE },
      select: { rollNo: true, parentName: true, parentPhone: true },
    }),
    prisma.omScan.findMany({
      where: { schoolId, classLevel: params.classLevel, answerKey: { testNumber: resultSet.testNumber } },
      select: { rollNo: true, examDate: true, testId: true },
    }),
  ]);
  const parents = new Map(students.map((row) => [foldRoll(row.rollNo), row]));
  const scanByRoll = new Map<string, { examDate: Date | null; testId: string }>();
  for (const scan of scans) {
    const roll = foldRoll(scan.rollNo);
    if (roll) scanByRoll.set(roll, scan);
  }
  const mostCommon = (values: string[]) => {
    const counts = new Map<string, number>();
    for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  };
  const classExamDate = mostCommon(scans.flatMap((scan) => (scan.examDate ? [formatExamDate(scan.examDate)] : [])));
  const testId =
    mostCommon(scans.map((scan) => scan.testId.trim())) || (cards.find((card) => card.testId)?.testId ?? "");

  // Same as the template: only subjects someone in this class actually wrote.
  const usedSubjects = paperSubjects
    .map((paper, index) => ({ paper, index }))
    .filter(({ index }) => cards.some((card) => card.paperMarks?.[index] != null));
  const subjects = usedSubjects.length
    ? usedSubjects
    : paperSubjects.map((paper, index) => ({ paper, index }));
  const initials = subjectInitials(subjects.map(({ paper }) => paper.label));

  const headers = [
    "S.No",
    "Class",
    "Section",
    "Program",
    "Reg No",
    "Student Name",
    "Parent Name",
    "Parent Phone",
    "Test ID",
    "Date of Examination",
    "Rank",
    ...subjects.map(({ paper }) => titleCase(paper.label)),
    "Total",
    "Percentage",
    "Status",
    "Message",
  ];
  const widths = [6, 7, 10, 16, 11, 30, 18, 13, 11, 13, 7, ...subjects.map(() => 10), 11, 11, 10, 34];

  // Section A first, then B…; registration order inside each section.
  const byRoll = cards.slice().sort((a, b) => {
    const ra = foldRoll(a.student.rollNo);
    const rb = foldRoll(b.student.rollNo);
    if (!ra !== !rb) return ra ? -1 : 1;
    if (ra !== rb) return naturalSort(ra, rb);
    return naturalSort(a.student.name, b.student.name);
  });
  const ordered = groupBySection(byRoll).flatMap((group) => group.cards);

  const testIdOf = (card: ClassCard) => {
    const roll = foldRoll(card.student.rollNo);
    return (roll ? scanByRoll.get(roll)?.testId : "") || card.testId || testId;
  };

  const rowFor = (card: ClassCard, serial: number): Cell[] => {
    const roll = foldRoll(card.student.rollNo);
    const parent = roll ? parents.get(roll) : undefined;
    const scan = roll ? scanByRoll.get(roll) : undefined;
    const examDate = scan?.examDate ? formatExamDate(scan.examDate) : classExamDate;
    const appeared = cardHasMarks(card);
    const identity: Cell[] = [
      serial,
      params.classLevel,
      card.section,
      card.programName || null,
      card.student.rollNo || null,
      card.student.name,
      parent?.parentName || null,
      parent?.parentPhone || null,
      testIdOf(card) || null,
      examDate || null,
    ];
    if (!appeared) {
      return [...identity, null, ...subjects.map(() => null), null, null, "Absent", "Absent"];
    }
    // Whole numbers only: each subject rounds up, and the total is the sum of those, so they add up.
    const ceiled = (card.paperMarks ?? []).map(ceilMark);
    const marks = subjects.map(({ paper, index }) => {
      const value = ceiled[index];
      return value == null ? "-" : `${value}/${paper.max ?? 100}`;
    });
    const parts = subjects.flatMap(({ index }, at) => {
      const value = ceiled[index];
      return value == null ? [] : [`${initials[at]}-${value}`];
    });
    const taken = ceiled.filter((value): value is number => value != null);
    const totalMarks = taken.length ? taken.reduce((sum, value) => sum + value, 0) : ceilMark(card.total);
    const total = totalMarks != null ? `${totalMarks}/${card.totalMax ?? ""}` : null;
    // Percentage also rounds up (160/300 → 54%), from the whole-number total.
    const percent =
      totalMarks != null && card.totalMax
        ? `${Math.ceil((totalMarks / card.totalMax) * 100 - 1e-9)}%`
        : card.percentage != null
          ? `${Math.ceil(card.percentage - 1e-9)}%`
          : null;
    return [
      ...identity,
      card.classRank,
      ...marks,
      total,
      percent,
      "Appeared",
      total ? `${total};${parts.join(",")}.` : parts.join(","),
    ];
  };

  const schoolName = resultSet.school.name;
  // Each section names its own program and Test ID (6-A New Advanced, 6-B New Integrated).
  const titleFor = (label: string, group: ClassCard[]) => {
    const programs = [...new Set(group.map((card) => card.programName.trim()).filter(Boolean))].join(" / ");
    const testIds = [...new Set(group.map(testIdOf).filter(Boolean))].join(" / ");
    return [
      schoolName,
      programs,
      label,
      `Test ${resultSet.testNumber}`,
      testIds ? `Test ID ${testIds}` : null,
      classExamDate ? `Date of Examination ${classExamDate}` : null,
      "Marks + message",
    ]
      .filter(Boolean)
      .join("  |  ");
  };

  const workbook = new ExcelJS.Workbook();
  const used = new Set<string>();
  const base = {
    headers,
    widths,
    leftAligned: ["Student Name", "Parent Name", "Message"],
  };
  addStyledSheet(
    workbook,
    {
      ...base,
      name: `Class ${params.classLevel}`,
      title: titleFor(`Class ${params.classLevel}`, ordered),
      rows: ordered.map((card, index) => rowFor(card, index + 1)),
    },
    used,
  );
  const sections = groupBySection(ordered);
  if (sections.length > 1) {
    for (const { section, cards: sectionCards } of sections) {
      addStyledSheet(
        workbook,
        {
          ...base,
          name: `${params.classLevel}-${section}`,
          title: titleFor(`Class ${params.classLevel}-${section}`, sectionCards),
          rows: sectionCards.map((card, index) => rowFor(card, index + 1)),
        },
        used,
      );
    }
  }

  return {
    data: await workbookBuffer(workbook),
    fileName: downloadFileName(
      [schoolName, `Test-${resultSet.testNumber}`, `Class-${params.classLevel}`, "marks-message"],
      "xlsx",
    ),
  };
}
