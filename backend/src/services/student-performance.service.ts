import { prisma } from "../config/database.js";
import * as programRepository from "../repositories/program.repository.js";
import * as resultRepository from "../repositories/result.repository.js";
import type { CellValue } from "../utils/excel.js";
import {
  columnRole,
  foldRoll,
  maxFromLabel,
  numberCell,
  type RankPeerTotals,
  recomputeSheet,
  sheetTotals,
  subjectCodeFromHeader,
  withRankColumns,
} from "../utils/result-columns.js";

export type StudentTestResult = {
  resultSetId: string;
  testNumber: number;
  testId: string | null;
  /** Saved OMR for this test when one exists. */
  scanId: string | null;
  programName: string;
  classLevel: number;
  published: boolean;
  date: string;
  subjects: Array<{
    label: string;
    marks: number | null;
    max: number | null;
    percentage: number | null;
  }>;
  total: number | null;
  totalMax: number | null;
  percentage: number | null;
  classRank: number | null;
  sectionRank: number | null;
  overallRank: number | null;
};

/** Prefer MATHEMATICS over MATHS so report menus and sheet headers match. */
const subjectLabel = (column: string) => {
  const stripped = column
    .replace(/\s*\(.*\)\s*$/, "")
    .trim()
    .toUpperCase();
  return subjectCodeFromHeader(column) ?? stripped;
};
const percentOf = (marks: number | null, max: number | null) =>
  marks != null && max ? Math.round((marks / max) * 10000) / 100 : null;

/**
 * Loads a school's result sets once and returns a lookup from registration number to
 * that student's tests (in test order), so a whole class costs one query.
 */
export async function schoolTestResultsIndex(
  schoolId: string,
  options: { publishedOnly: boolean },
): Promise<(rollNo: string) => StudentTestResult[]> {
  const sets = await prisma.resultSet.findMany({
    where: { schoolId, ...(options.publishedOnly ? { published: true } : {}) },
    select: {
      id: true,
      testId: true,
      testNumber: true,
      programCode: true,
      programName: true,
      published: true,
      publishedAt: true,
      createdAt: true,
      sheets: {
        select: {
          classLevel: true,
          published: true,
          publishedAt: true,
          columns: true,
          rows: { select: { values: true }, orderBy: { position: "asc" } },
        },
      },
    },
  });

  const programNames = new Map<string, string>();
  const programName = async (code: string | null, custom: string | null) => {
    if (custom) return custom;
    if (!code) return "";
    if (!programNames.has(code)) {
      programNames.set(code, (await programRepository.findProgramByCode(code))?.name ?? code);
    }
    return programNames.get(code)!;
  };

  // Peer totals once per test×class so class / overall ranks match the results table.
  const peerCache = new Map<string, RankPeerTotals>();
  const peersFor = async (testNumber: number, classLevel: number, excludeSetId: string) => {
    const key = `${testNumber}:${classLevel}:${excludeSetId}`;
    const cached = peerCache.get(key);
    if (cached) return cached;
    const sheets = await resultRepository.listSheetsForTestClass(testNumber, classLevel);
    const otherClassTotals: Array<number | null> = [];
    const otherOverallTotals: Array<number | null> = [];
    for (const peer of sheets) {
      if (peer.resultSet.id === excludeSetId) continue;
      const totals = sheetTotals(
        peer.columns as string[],
        peer.rows.map(({ values }) => values as CellValue[]),
      );
      otherOverallTotals.push(...totals);
      if (peer.resultSet.schoolId === schoolId) otherClassTotals.push(...totals);
    }
    const peers = { otherClassTotals, otherOverallTotals };
    peerCache.set(key, peers);
    return peers;
  };

  const byRoll = new Map<string, StudentTestResult[]>();
  for (const set of sets) {
    const setProgramName = await programName(set.programCode, set.programName);
    for (const sheet of set.sheets) {
      if (options.publishedOnly && !sheet.published) continue;
      const peers = await peersFor(set.testNumber, sheet.classLevel, set.id);
      const ranked = withRankColumns(
        Array.isArray(sheet.columns) ? (sheet.columns as string[]) : [],
        sheet.rows.map((row) => (Array.isArray(row.values) ? (row.values as CellValue[]) : [])),
        sheet.classLevel,
        peers,
      );
      const columns = ranked.columns;
      const roles = columns.map(columnRole);
      const rollCol = roles.indexOf("roll");
      if (rollCol < 0) continue;
      const rows = recomputeSheet(columns, ranked.rows, sheet.classLevel, peers);
      const seen = new Set<string>();
      for (const row of rows) {
        const roll = foldRoll(row[rollCol]);
        if (!roll || seen.has(roll)) continue;
        seen.add(roll);

        const at = (role: NonNullable<ReturnType<typeof columnRole>>) => roles.indexOf(role);
        const subjectCols = roles.flatMap((role, index) => (role === "subject" ? [index] : []));
        const subjects = subjectCols.map((index) => {
          const marks = numberCell(row[index]);
          const max = maxFromLabel(columns[index]!);
          return {
            label: subjectLabel(columns[index]!),
            marks: marks == null ? null : Number(marks.toFixed(3)),
            max,
            percentage: percentOf(marks, max),
          };
        });
        const rawTotal = numberCell(row[at("total")]);
        const total = rawTotal == null ? null : Number(rawTotal.toFixed(3));
        if (total == null && subjects.every((subject) => subject.marks == null)) continue;

        const totalCol = at("total");
        const totalMax =
          (totalCol >= 0 ? maxFromLabel(columns[totalCol]!) : null) ??
          (subjects.reduce((sum, subject) => sum + (subject.max ?? 0), 0) || null);
        const list = byRoll.get(roll) ?? [];
        byRoll.set(roll, list);
        list.push({
          resultSetId: set.id,
          testNumber: set.testNumber,
          testId: /^T-\d+$/i.test(set.testId) ? null : set.testId,
          scanId: null,
          programName: setProgramName,
          classLevel: sheet.classLevel,
          published: sheet.published,
          date: (sheet.publishedAt ?? set.publishedAt ?? set.createdAt).toISOString(),
          subjects,
          total,
          totalMax,
          percentage: numberCell(row[at("percentage")]) ?? percentOf(total, totalMax),
          classRank: numberCell(row[at("classRank")]),
          sectionRank: numberCell(row[at("sectionRank")]),
          overallRank: numberCell(row[at("overallRank")]),
        });
      }
    }
  }

  for (const list of byRoll.values()) {
    list.sort((a, b) => a.testNumber - b.testNumber || a.date.localeCompare(b.date));
  }
  return (rollNo) => byRoll.get(foldRoll(rollNo)) ?? [];
}

/** Every saved test for one student (matched by registration number), in test order. */
export async function studentTestResults(
  student: { schoolId: string; rollNo: string },
  options: { publishedOnly: boolean },
): Promise<StudentTestResult[]> {
  const results = (await schoolTestResultsIndex(student.schoolId, options))(student.rollNo);
  if (results.length === 0) return results;

  const roll = foldRoll(student.rollNo);
  const scans = await prisma.omScan.findMany({
    where: { schoolId: student.schoolId, rollNo: roll },
    select: {
      id: true,
      testId: true,
      classLevel: true,
      answerKey: { select: { testNumber: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
  if (scans.length === 0) return results;

  return results.map((result) => {
    const match =
      (result.testId
        ? scans.find((scan) => scan.testId === result.testId && scan.classLevel === result.classLevel)
        : undefined) ??
      scans.find(
        (scan) =>
          scan.answerKey.testNumber === result.testNumber && scan.classLevel === result.classLevel,
      );
    return { ...result, scanId: match?.id ?? null };
  });
}
