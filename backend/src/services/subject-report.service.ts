import { StudentStatus } from "../generated/prisma/enums.js";
import * as studentRepository from "../repositories/student.repository.js";
import { AppError } from "../utils/app-error.js";
import { foldRoll } from "../utils/result-columns.js";
import { schoolTestResultsIndex } from "./student-performance.service.js";
import type { TeacherAccountDto } from "./teacher.service.js";

export type SubjectReportQuery = {
  schoolId: string;
  classLevel: number;
  sectionId?: string;
};

export type SubjectReportRow = {
  studentId: string;
  rollNo: string;
  name: string;
  sectionName: string | null;
  /** Percentage per test number; null when the student has no marks for that test. */
  scores: Record<number, number | null>;
  average: number | null;
};

export type SubjectReport = {
  classLevel: number;
  tests: number[];
  rows: SubjectReportRow[];
  /** Class mean for each test (students with a score only). */
  testAverages: Record<number, number | null>;
  /** Mean of student averages. */
  overallAverage: number | null;
};

function mean(values: number[]) {
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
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

/** Class matrix: students × Test 1..N percentages, with student and class averages. */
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
  const built = students.map((student) => {
    const results = resultsFor(student.rollNo).filter(
      (result) => result.classLevel === query.classLevel,
    );
    const scores: Record<number, number | null> = {};
    const values: number[] = [];
    for (const result of results) {
      testSet.add(result.testNumber);
      // Always % so Test 300M and Test 400M stay comparable.
      const score =
        result.total != null && result.totalMax
          ? Math.round((result.total / result.totalMax) * 10000) / 100
          : result.percentage;
      scores[result.testNumber] = score;
      if (score != null) values.push(score);
    }
    return {
      studentId: student.id,
      rollNo: student.rollNo,
      name: student.name,
      sectionName: student.section?.name ?? null,
      scores,
      average: mean(values),
    } satisfies SubjectReportRow;
  });

  // Stable roll order (same as roster).
  built.sort((a, b) =>
    foldRoll(a.rollNo).localeCompare(foldRoll(b.rollNo), undefined, { numeric: true }),
  );

  const tests = [...testSet].sort((a, b) => a - b);
  for (const row of built) {
    for (const test of tests) {
      if (!(test in row.scores)) row.scores[test] = null;
    }
  }

  const testAverages: Record<number, number | null> = {};
  for (const test of tests) {
    testAverages[test] = mean(
      built.map((row) => row.scores[test]).filter((value): value is number => value != null),
    );
  }

  return {
    classLevel: query.classLevel,
    tests,
    rows: built,
    testAverages,
    overallAverage: mean(
      built.map((row) => row.average).filter((value): value is number => value != null),
    ),
  };
}
