import { StudentStatus } from "../generated/prisma/enums.js";
import * as studentRepository from "../repositories/student.repository.js";
import { AppError } from "../utils/app-error.js";
import { foldName, foldRoll, isBlankRoll, subjectCodeFromHeader } from "../utils/result-columns.js";
import {
  schoolTestResultsIndex,
  type StudentTestResult,
} from "./student-performance.service.js";
import type { TeacherAccountDto } from "./teacher.service.js";

export type SubjectReportQuery = {
  schoolId: string;
  classLevel: number;
  sectionId?: string;
  /** ALL = paper total; else MATHEMATICS / PHYSICS / CHEMISTRY / BIOLOGY. */
  subject?: string;
};

export type SubjectReportScore = {
  /** Raw total marks for the test / subject. */
  marks: number | null;
  /** Paper or subject max (e.g. 300 / 100). */
  max: number | null;
  /** Percentage. */
  percentage: number | null;
};

export type SubjectReportOption = {
  code: string;
  label: string;
};

export type SubjectReportRow = {
  studentId: string;
  rollNo: string;
  name: string;
  sectionName: string | null;
  scores: Record<number, SubjectReportScore | null>;
  average: SubjectReportScore | null;
};

export type SubjectReport = {
  classLevel: number;
  /** Active filter: ALL or a subject code. */
  subject: string;
  /** Buttons the caller may open (admin/school = all; teacher = assigned only). */
  subjects: SubjectReportOption[];
  tests: number[];
  /** Max per test for the active subject — shown in column headings. */
  testMaxes: Record<number, number | null>;
  rows: SubjectReportRow[];
  testAverages: Record<number, SubjectReportScore | null>;
  overallAverage: SubjectReportScore | null;
};

/** Fixed report tabs — All subjects + the four science papers. */
export const SUBJECT_REPORT_OPTIONS: SubjectReportOption[] = [
  { code: "ALL", label: "All subjects" },
  { code: "MATHEMATICS", label: "Maths" },
  { code: "PHYSICS", label: "Physics" },
  { code: "CHEMISTRY", label: "Chemistry" },
  { code: "BIOLOGY", label: "Biology" },
];

const SUBJECT_CODES = new Set(
  SUBJECT_REPORT_OPTIONS.map((row) => row.code).filter((code) => code !== "ALL"),
);

function mean(values: number[]) {
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
}

function meanScore(scores: SubjectReportScore[]): SubjectReportScore | null {
  const marks = mean(scores.map((row) => row.marks).filter((value): value is number => value != null));
  const max = mean(scores.map((row) => row.max).filter((value): value is number => value != null));
  const percentage = mean(
    scores.map((row) => row.percentage).filter((value): value is number => value != null),
  );
  if (marks == null && percentage == null) return null;
  return { marks, max, percentage };
}

function normalizeSubjectCode(value: string | undefined | null) {
  const raw = (value ?? "").trim();
  if (!raw || raw.toUpperCase() === "ALL") return "ALL";
  return subjectCodeFromHeader(raw) ?? raw.toUpperCase();
}

function scoreFromResult(result: StudentTestResult, subject: string): SubjectReportScore | null {
  if (subject === "ALL") {
    const marks = result.total;
    const max = result.totalMax;
    const percentage =
      marks != null && max ? Math.round((marks / max) * 10000) / 100 : result.percentage;
    if (marks == null && percentage == null) return null;
    return { marks, max, percentage };
  }

  const match = result.subjects.find((row) => {
    const code = subjectCodeFromHeader(row.label) ?? row.label.toUpperCase();
    return code === subject;
  });
  if (!match) return null;
  const marks = match.marks;
  const max = match.max;
  const percentage =
    match.percentage ??
    (marks != null && max ? Math.round((marks / max) * 10000) / 100 : null);
  if (marks == null && percentage == null) return null;
  return { marks, max, percentage };
}

function teacherAssignedSubjectCodes(teacher: TeacherAccountDto, classLevel: number) {
  const codes = new Set<string>();
  for (const row of teacher.assignments) {
    if (row.classLevel !== classLevel) continue;
    const code = normalizeSubjectCode(row.subject);
    if (code !== "ALL" && SUBJECT_CODES.has(code)) codes.add(code);
  }
  return codes;
}

function allowedSubjectOptions(teacher?: TeacherAccountDto, classLevel?: number) {
  // Admin / school: every tab. Teacher: assigned subjects only (no "All subjects").
  if (!teacher || classLevel == null) return SUBJECT_REPORT_OPTIONS;
  const assigned = teacherAssignedSubjectCodes(teacher, classLevel);
  if (assigned.size === 0) {
    // Class teacher with no subject rows — overall totals only.
    return SUBJECT_REPORT_OPTIONS.filter((row) => row.code === "ALL");
  }
  return SUBJECT_REPORT_OPTIONS.filter((row) => assigned.has(row.code));
}

type TeacherScope =
  | { sectionId: string }
  | { programId: string; classLevel: number; sectionId: null }
  | { programId: string; classLevel: number };

function teacherScope(teacher: TeacherAccountDto): TeacherScope[] {
  const scopeOr: TeacherScope[] = [];
  for (const slot of teacher.classTeacherSections ?? []) {
    if (slot.kind === "section" && slot.sectionId) {
      scopeOr.push({ sectionId: slot.sectionId });
    } else if (slot.kind === "class") {
      scopeOr.push({
        programId: slot.programId,
        classLevel: slot.classLevel,
        sectionId: null,
      });
    }
  }
  for (const row of teacher.assignments) {
    scopeOr.push({ programId: row.programId, classLevel: row.classLevel });
  }
  return scopeOr;
}

function teacherSeesClass(teacher: TeacherAccountDto, classLevel: number, sectionId?: string) {
  const classTeacher = (teacher.classTeacherSections ?? []).some((slot) => {
    if (slot.classLevel !== classLevel) return false;
    if (slot.kind === "class") return !sectionId;
    return !sectionId || slot.sectionId === sectionId;
  });
  if (classTeacher) return true;
  return teacher.assignments.some((row) => row.classLevel === classLevel);
}

/** Class matrix: students × Test 1..N marks + %, filtered by subject tab. */
export async function getSubjectReport(
  query: SubjectReportQuery,
  options: { publishedOnly: boolean; teacher?: TeacherAccountDto },
): Promise<SubjectReport> {
  if (options.teacher) {
    if (options.teacher.school.id !== query.schoolId) {
      throw new AppError(403, "You can only open reports for your school");
    }
    if (!teacherSeesClass(options.teacher, query.classLevel, query.sectionId)) {
      throw new AppError(403, "You are not assigned to this class");
    }
  }

  const subjects = allowedSubjectOptions(options.teacher, query.classLevel);
  let subject = normalizeSubjectCode(query.subject);
  if (!subjects.some((row) => row.code === subject)) {
    subject = subjects[0]?.code ?? "ALL";
  }
  if (subject !== "ALL" && !SUBJECT_CODES.has(subject)) {
    throw new AppError(400, "Unknown subject filter");
  }

  const listQuery = {
    page: 1,
    pageSize: 500,
    classLevel: query.classLevel,
    sectionId: query.sectionId,
    wholeClass: undefined as boolean | undefined,
    status: StudentStatus.ACTIVE,
  };

  const students = options.teacher
    ? (
        await studentRepository.findStudentsForTeacher(
          query.schoolId,
          teacherScope(options.teacher),
          listQuery,
        )
      ).items
    : (
        await studentRepository.findStudents({
          ...listQuery,
          schoolId: query.schoolId,
        })
      ).items;

  const resultsFor = await schoolTestResultsIndex(query.schoolId, {
    publishedOnly: options.publishedOnly,
  });

  const testSet = new Set<number>();
  const testMaxes: Record<number, number | null> = {};
  const toRow = (
    studentId: string,
    rollNo: string,
    name: string,
    sectionName: string | null,
    results: ReturnType<typeof resultsFor>,
  ): SubjectReportRow => {
    const scores: Record<number, SubjectReportScore | null> = {};
    const scored: SubjectReportScore[] = [];
    for (const result of results.filter((row) => row.classLevel === query.classLevel)) {
      const score = scoreFromResult(result, subject);
      if (!score) continue;
      scores[result.testNumber] = score;
      testSet.add(result.testNumber);
      if (
        score.max != null &&
        (testMaxes[result.testNumber] == null || score.max > (testMaxes[result.testNumber] ?? 0))
      ) {
        testMaxes[result.testNumber] = score.max;
      }
      scored.push(score);
    }
    return {
      studentId,
      rollNo,
      name,
      sectionName,
      scores,
      average: meanScore(scored),
    };
  };

  const built = students
    .map((student) =>
      toRow(
        student.id,
        student.rollNo,
        student.name,
        student.section?.name ?? null,
        resultsFor(student.rollNo, student.name),
      ),
    )
    // Registered students always show. Blank-reg only when they scored this subject.
    .filter((row) => !isBlankRoll(row.rollNo) || row.average != null);

  const seenNames = new Set(built.map((row) => foldName(row.name)).filter(Boolean));
  for (const walkIn of resultsFor.blankWalkIns) {
    const folded = foldName(walkIn.name);
    if (folded && seenNames.has(folded)) continue;
    const row = toRow(`walk-in:${walkIn.name}`, "", walkIn.name, null, walkIn.results);
    if (row.average == null) continue;
    built.push(row);
    if (folded) seenNames.add(folded);
  }

  built.sort((a, b) => {
    const rollA = foldRoll(a.rollNo);
    const rollB = foldRoll(b.rollNo);
    if (rollA && rollB) {
      return rollA.localeCompare(rollB, undefined, { numeric: true });
    }
    if (rollA) return -1;
    if (rollB) return 1;
    return foldName(a.name).localeCompare(foldName(b.name));
  });

  const tests = [...testSet].sort((a, b) => a - b);
  for (const row of built) {
    for (const test of tests) {
      if (!(test in row.scores)) row.scores[test] = null;
    }
  }

  const testAverages: Record<number, SubjectReportScore | null> = {};
  for (const test of tests) {
    testAverages[test] = meanScore(
      built
        .map((row) => row.scores[test])
        .filter((value): value is SubjectReportScore => value != null),
    );
  }

  return {
    classLevel: query.classLevel,
    subject,
    subjects,
    tests,
    testMaxes: Object.fromEntries(tests.map((test) => [test, testMaxes[test] ?? null])),
    rows: built,
    testAverages,
    overallAverage: meanScore(
      built.map((row) => row.average).filter((value): value is SubjectReportScore => value != null),
    ),
  };
}
