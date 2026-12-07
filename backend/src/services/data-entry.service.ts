import { prisma } from "../config/database.js";
import type {
  DataEntryPendingPdfQueryInput,
  DataEntryProgressQueryInput,
} from "../schemas/data-entry.schema.js";
import { loadVitaranLogo } from "./brand-page.js";
import { renderPendingSchoolsPdf } from "./pending-schools.pdf.js";

/** Data entry runs on Indian office hours, so "today" / "yesterday" are IST days. */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Always show at least these many result rows, even before any school gets there. */
const MIN_RESULT_ROWS = 3;

export type DataEntryCount = {
  today: number;
  yesterday: number;
  /** Null when no date filter is applied. */
  range: number | null;
  total: number;
};

export type DataEntryDay = {
  date: string;
  schools: number;
  students: number;
  /** Schools that uploaded their first test results that day. */
  results: number;
};

export type DataEntryStudentGap = {
  code: string;
  name: string;
  /** Class levels the school is enrolled in that still have no students. */
  missingClasses: number[];
  /** Class levels that already have students. */
  filledClasses: number[];
};

export type DataEntryResultGap = {
  code: string;
  name: string;
  /** Classes the school is enrolled in (all have students). */
  classes: number[];
};

export type DataEntryProgress = {
  timezone: "Asia/Kolkata";
  today: string;
  yesterday: string;
  range: { from: string | null; to: string | null } | null;
  totalSchools: number;
  /** Per-day activity for the chart: the filtered range, or the last 14 days. */
  daily: DataEntryDay[];
  /** Schools still missing students in one or more enrolled classes. */
  studentGaps: DataEntryStudentGap[];
  studentGapsTotal: number;
  /** Schools with students in every class that have not uploaded any test results yet. */
  resultGaps: DataEntryResultGap[];
  resultGapsTotal: number;
  /** Schools created. */
  schoolsAdded: DataEntryCount;
  /** Schools where every class has at least one student. */
  studentsAdded: DataEntryCount;
  /** Most distinct tests any single school has results for. */
  topTest: number;
  /** One row per N (1 … topTest): schools with results uploaded for at least N distinct tests. */
  results: { tests: number; counts: DataEntryCount }[];
};

function istDayKey(date: Date) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function buildCounter(
  dayKeys: string[],
  today: string,
  yesterday: string,
  range: DataEntryProgressQueryInput | null,
) {
  const from = range?.from ?? null;
  const to = range?.to ?? null;
  const counts: DataEntryCount = {
    today: 0,
    yesterday: 0,
    range: range ? 0 : null,
    total: dayKeys.length,
  };
  for (const key of dayKeys) {
    if (key === today) counts.today += 1;
    if (key === yesterday) counts.yesterday += 1;
    if (counts.range !== null && (!from || key >= from) && (!to || key <= to)) {
      counts.range += 1;
    }
  }
  return counts;
}

const DEFAULT_TREND_DAYS = 14;
const MAX_TREND_DAYS = 92;

function addDays(day: string, delta: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive list of day keys the trend chart covers (capped at ~3 months). */
function trendWindow(today: string, range: DataEntryProgressQueryInput | null) {
  let to = range?.to ?? today;
  let from = range?.from ?? addDays(to, -(DEFAULT_TREND_DAYS - 1));
  if (from > to) [from, to] = [to, from];
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
  if (span >= MAX_TREND_DAYS) from = addDays(to, -(MAX_TREND_DAYS - 1));
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

function tally(days: string[]) {
  const byDay = new Map<string, number>();
  for (const day of days) byDay.set(day, (byDay.get(day) ?? 0) + 1);
  return byDay;
}

type TestFirstUpload = { school_id: string; test_number: number; first_at: Date };

export async function getDataEntryProgress(
  query: DataEntryProgressQueryInput,
): Promise<DataEntryProgress> {
  const now = new Date();
  const today = istDayKey(now);
  const yesterday = istDayKey(new Date(now.getTime() - DAY_MS));
  const range = query.from || query.to ? query : null;

  const [schools, programClasses, classes, sections, firstStudents, testUploads] = await Promise.all([
    prisma.school.findMany({ select: { id: true, code: true, name: true, createdAt: true } }),
    prisma.schoolProgramClass.findMany({
      select: { classLevel: true, schoolProgram: { select: { schoolId: true } } },
    }),
    prisma.schoolClass.findMany({ select: { schoolId: true, classLevel: true } }),
    prisma.schoolSection.findMany({ select: { schoolId: true, classLevel: true } }),
    prisma.student.groupBy({
      by: ["schoolId", "classLevel"],
      _min: { createdAt: true },
    }),
    // One row per school + test number with when its first class sheet was uploaded.
    prisma.$queryRaw<TestFirstUpload[]>`
      SELECT rs.school_id, rs.test_number, MIN(sh.created_at) AS first_at
      FROM result_sheets sh
      JOIN result_sets rs ON rs.id = sh.result_set_id
      GROUP BY rs.school_id, rs.test_number
    `,
  ]);

  // Schools-added dates.
  const schoolDays = schools.map((school) => istDayKey(school.createdAt));

  // Students: a school is "done" the day its last enrolled class got its first student.
  // Enrolled classes = every class level from its programs, seat setup and sections.
  const levelsBySchool = new Map<string, Set<number>>();
  const enrolled = [
    ...programClasses.map((row) => ({
      schoolId: row.schoolProgram.schoolId,
      classLevel: row.classLevel,
    })),
    ...classes,
    ...sections,
  ];
  for (const row of enrolled) {
    const levels = levelsBySchool.get(row.schoolId) ?? new Set<number>();
    levels.add(row.classLevel);
    levelsBySchool.set(row.schoolId, levels);
  }
  const firstStudentAt = new Map<string, Date>();
  for (const row of firstStudents) {
    const createdAt = row._min.createdAt;
    if (createdAt) firstStudentAt.set(`${row.schoolId}:${row.classLevel}`, createdAt);
  }
  const studentDays: string[] = [];
  const studentsCompletedAt = new Map<string, number>();
  const gaps: DataEntryStudentGap[] = [];
  const completedSchools: { id: string; code: string; name: string; classes: number[] }[] = [];
  for (const school of schools) {
    const levels = [...(levelsBySchool.get(school.id) ?? [])].sort((a, b) => a - b);
    if (levels.length === 0) continue;
    let completedAt = 0;
    const missing: number[] = [];
    const filled: number[] = [];
    for (const level of levels) {
      const first = firstStudentAt.get(`${school.id}:${level}`);
      if (first) {
        filled.push(level);
        completedAt = Math.max(completedAt, first.getTime());
      } else {
        missing.push(level);
      }
    }
    if (missing.length === 0) {
      studentsCompletedAt.set(school.id, completedAt);
      studentDays.push(istDayKey(new Date(completedAt)));
      completedSchools.push({ id: school.id, code: school.code, name: school.name, classes: levels });
    } else {
      gaps.push({
        code: school.code,
        name: school.name,
        missingClasses: missing,
        filledClasses: filled,
      });
    }
  }
  // Closest to done first.
  gaps.sort((a, b) => a.missingClasses.length - b.missingClasses.length);

  // Results: only schools with students in every enrolled class count. Such a school
  // reaches "N tests" on the later of its N-th distinct test upload and its students finishing.
  const testDatesBySchool = new Map<string, number[]>();
  for (const row of testUploads) {
    if (!studentsCompletedAt.has(row.school_id)) continue;
    const dates = testDatesBySchool.get(row.school_id) ?? [];
    dates.push(new Date(row.first_at).getTime());
    testDatesBySchool.set(row.school_id, dates);
  }
  const resultGaps: DataEntryResultGap[] = completedSchools
    .filter((school) => !testDatesBySchool.has(school.id))
    .map(({ code, name, classes }) => ({ code, name, classes }))
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  let topTest = 0;
  for (const dates of testDatesBySchool.values()) topTest = Math.max(topTest, dates.length);
  const rowCount = Math.max(topTest, MIN_RESULT_ROWS);
  const milestoneDays: string[][] = Array.from({ length: rowCount }, () => []);
  for (const [schoolId, dates] of testDatesBySchool) {
    const studentsDone = studentsCompletedAt.get(schoolId)!;
    dates.sort((a, b) => a - b);
    dates.forEach((uploaded, index) => {
      milestoneDays[index]!.push(istDayKey(new Date(Math.max(uploaded, studentsDone))));
    });
  }

  const schoolsByDay = tally(schoolDays);
  const studentsByDay = tally(studentDays);
  const resultsByDay = tally(milestoneDays[0] ?? []);
  const daily: DataEntryDay[] = trendWindow(today, range).map((date) => ({
    date,
    schools: schoolsByDay.get(date) ?? 0,
    students: studentsByDay.get(date) ?? 0,
    results: resultsByDay.get(date) ?? 0,
  }));

  const counter = (days: string[]) => buildCounter(days, today, yesterday, range);

  return {
    timezone: "Asia/Kolkata",
    today,
    yesterday,
    range: range ? { from: range.from ?? null, to: range.to ?? null } : null,
    totalSchools: schools.length,
    daily,
    studentGaps: gaps,
    studentGapsTotal: gaps.length,
    resultGaps,
    resultGapsTotal: resultGaps.length,
    schoolsAdded: counter(schoolDays),
    studentsAdded: counter(studentDays),
    topTest,
    results: milestoneDays.map((days, index) => ({ tests: index + 1, counts: counter(days) })),
  };
}

const classesLabel = (levels: number[]) => `Class ${levels.join(", ")}`;

/** PDF of the schools still waiting on students or results, for the data entry team. */
export async function getPendingSchoolsPdf({ kind }: DataEntryPendingPdfQueryInput) {
  const progress = await getDataEntryProgress({});
  const students = kind === "students";
  const rows = students
    ? progress.studentGaps.map((gap) => ({
        code: gap.code,
        name: gap.name,
        detail: classesLabel(gap.missingClasses),
      }))
    : progress.resultGaps.map((gap) => ({
        code: gap.code,
        name: gap.name,
        detail: classesLabel(gap.classes),
      }));
  const title = students ? "Students pending" : "Results pending";
  const data = await renderPendingSchoolsPdf(
    {
      title,
      subtitle: `${rows.length} ${rows.length === 1 ? "school" : "schools"}  |  ${progress.today}`,
      detailHeader: students ? "Classes missing students" : "Classes",
      rows,
    },
    await loadVitaranLogo(),
  );
  return { fileName: `${kind}-pending-schools-${progress.today}.pdf`, data };
}
