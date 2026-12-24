import { prisma } from "../config/database.js";
import type { Prisma } from "../generated/prisma/client.js";

const scanSelect = {
  id: true,
  testId: true,
  rollNo: true,
  studentName: true,
  classLevel: true,
  sectionName: true,
  programName: true,
  examDate: true,
  answers: true,
  flags: true,
  subjectScores: true,
  correct: true,
  wrong: true,
  blank: true,
  total: true,
  maxTotal: true,
  confidence: true,
  fileName: true,
  actor: true,
  createdAt: true,
  updatedAt: true,
  school: { select: { id: true, name: true, code: true, type: true } },
  answerKey: {
    select: {
      id: true,
      testNumber: true,
      classLevel: true,
      programCode: true,
      answers: true,
      keyTypeRanges: true,
      schoolId: true,
      school: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.OmScanSelect;

export type OmScanRow = Prisma.OmScanGetPayload<{ select: typeof scanSelect }>;

export async function findSchoolByName(name: string) {
  const value = name.trim();
  if (!value) return null;
  return prisma.school.findFirst({
    where: { name: { contains: value, mode: "insensitive" } },
    select: { id: true, name: true, code: true, type: true },
  });
}

/** Shared blank roll — empty string; match by student when set. */
function isSharedBlankRoll(rollNo: string) {
  return /^0+$/.test(rollNo.replace(/\D/g, "")) || rollNo.replace(/\D/g, "").length === 0;
}

export async function upsertOmScan(
  schoolId: string,
  rollNo: string,
  testId: string,
  classLevel: number,
  data: Prisma.OmScanUncheckedCreateInput,
) {
  const blank = isSharedBlankRoll(rollNo);
  const storedRoll = blank ? "" : rollNo;
  const studentId = typeof data.studentId === "string" ? data.studentId : null;
  // Blank roll is shared by every name-only sheet — match the same student (id, else name),
  // never "any blank OMR of this test", or each walk-in overwrites the previous one's sheet.
  const existing = !blank
    ? await prisma.omScan.findFirst({
        where: { schoolId, rollNo: storedRoll, testId, classLevel },
        select: { id: true },
      })
    : studentId
      ? await prisma.omScan.findFirst({
          where: { schoolId, studentId, testId, classLevel, rollNo: "" },
          select: { id: true },
        })
      : await prisma.omScan.findFirst({
          where: {
            schoolId,
            testId,
            classLevel,
            rollNo: "",
            studentId: null,
            studentName: { equals: data.studentName.trim(), mode: "insensitive" },
          },
          select: { id: true },
        });

  if (existing) {
    return prisma.omScan.update({
      where: { id: existing.id },
      data: { ...data, rollNo: storedRoll },
      select: scanSelect,
    });
  }
  return prisma.omScan.create({
    data: { ...data, rollNo: storedRoll },
    select: scanSelect,
  });
}

export type ClassScanFilter = { schoolId: string; testNumber: number; classLevel: number; program?: string };

function classScanWhere(filter: ClassScanFilter): Prisma.OmScanWhereInput {
  return {
    schoolId: filter.schoolId,
    classLevel: filter.classLevel,
    answerKey: { testNumber: filter.testNumber, ...(filter.program ? { programCode: filter.program } : {}) },
  };
}

export function findClassScans(filter: ClassScanFilter) {
  return prisma.omScan.findMany({
    where: classScanWhere(filter),
    select: {
      id: true,
      rollNo: true,
      studentName: true,
      testId: true,
      total: true,
      maxTotal: true,
      updatedAt: true,
    },
    orderBy: { rollNo: "asc" },
  });
}

/** Subject bands from saved OMRs for a class test — used to size result columns (300 vs 400). */
export function findClassScanSubjectScores(filter: ClassScanFilter) {
  return prisma.omScan.findMany({
    where: classScanWhere(filter),
    select: { subjectScores: true, maxTotal: true },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
}

/** Keep every saved sheet's evaluated test ID aligned with the answer key. */
export function syncTestIdForKey(answerKeyId: string, testId: string) {
  const value = testId.trim();
  if (!value) return Promise.resolve({ count: 0 });
  return prisma.omScan.updateMany({
    where: { answerKeyId, NOT: { testId: value } },
    data: { testId: value },
  });
}

/** Saved image bytes; scans saved before raw/preview existed fall back to the warped sheet. */
export function findScanImages(where: Prisma.OmScanWhereInput) {
  return prisma.omScan.findMany({
    where,
    select: {
      id: true,
      rollNo: true,
      studentName: true,
      schoolId: true,
      testId: true,
      total: true,
      sectionName: true,
      image: true,
      rawImage: true,
      previewImage: true,
    },
    orderBy: { total: "desc" },
  });
}

export function findClassScanImages(filter: ClassScanFilter) {
  return findScanImages(classScanWhere(filter));
}

export async function findScanIdsForKey(answerKeyId: string) {
  const rows = await prisma.omScan.findMany({ where: { answerKeyId }, select: { id: true }, orderBy: { createdAt: "asc" } });
  return rows.map((row) => row.id);
}

/** Schools that have saved sheets scored with this answer key (for regrade banners). */
export async function findSchoolIdsForKey(answerKeyId: string) {
  const rows = await prisma.omScan.findMany({
    where: { answerKeyId },
    select: { schoolId: true },
    distinct: ["schoolId"],
  });
  return rows.map((row) => row.schoolId);
}

/** What re-marking needs: the stored answers and the straightened sheet the marks are drawn on. */
export function findScanForRegrade(id: string) {
  return prisma.omScan.findUnique({
    where: { id },
    select: {
      id: true,
      schoolId: true,
      studentName: true,
      classLevel: true,
      sectionName: true,
      testId: true,
      rollNo: true,
      answers: true,
      flags: true,
      subjectScores: true,
      image: true,
    },
  });
}

export function updateScanScore(id: string, data: Prisma.OmScanUncheckedUpdateInput) {
  return prisma.omScan.update({ where: { id }, data, select: { id: true } });
}

/** Rebind a saved OMR (usually blank / name-only) onto a roster registration. */
export function rebindScanRoll(
  id: string,
  data: { rollNo: string; studentId: string; studentName: string; sectionName?: string | null },
) {
  return prisma.omScan.update({
    where: { id },
    data: {
      rollNo: data.rollNo,
      studentId: data.studentId,
      studentName: data.studentName,
      ...(data.sectionName !== undefined ? { sectionName: data.sectionName } : {}),
    },
    select: { id: true },
  });
}

/** Saved OMRs on this registration take the student's (new) roster name. */
export function renameScansForRoll(schoolId: string, rollNo: string, studentName: string) {
  return prisma.omScan.updateMany({
    where: { schoolId, rollNo: { equals: rollNo.trim(), mode: "insensitive" } },
    data: { studentName },
  });
}

/** Identity fields needed to assign a displayed OMR onto a roster registration. */
export function findScanForAssign(id: string) {
  return prisma.omScan.findUnique({
    where: { id },
    select: {
      id: true,
      schoolId: true,
      classLevel: true,
      rollNo: true,
      studentName: true,
      studentId: true,
      testId: true,
      answerKey: { select: { testNumber: true } },
    },
  });
}

/** Another saved OMR already sitting on this registration for the same test. */
export function findScanOnRoll(filter: {
  schoolId: string;
  rollNo: string;
  testId: string;
  classLevel: number;
}) {
  return prisma.omScan.findFirst({
    where: {
      schoolId: filter.schoolId,
      rollNo: { equals: filter.rollNo, mode: "insensitive" },
      testId: filter.testId,
      classLevel: filter.classLevel,
    },
    select: { id: true, rollNo: true },
  });
}

/**
 * Find OMR sheets to rebind onto a roster registration after Assign.
 * Match by testNumber (+ optional program) like delete/list — not exact testId,
 * which can differ across platform vs school keys for the same test.
 */
export function findClassScansForRebind(filter: {
  schoolId: string;
  testNumber: number;
  classLevel: number;
  rollNo: string;
  studentName?: string;
  program?: string;
}) {
  const blank = isSharedBlankRoll(filter.rollNo);
  return prisma.omScan.findMany({
    where: {
      ...classScanWhere({
        schoolId: filter.schoolId,
        testNumber: filter.testNumber,
        classLevel: filter.classLevel,
        program: filter.program,
      }),
      rollNo: blank ? "" : { equals: filter.rollNo, mode: "insensitive" },
      ...(blank && filter.studentName
        ? { studentName: { equals: filter.studentName, mode: "insensitive" } }
        : {}),
    },
    select: { id: true, rollNo: true, studentName: true, studentId: true },
    orderBy: { updatedAt: "desc" },
  });
}

export function findOmScans(where: Prisma.OmScanWhereInput) {
  return prisma.omScan.findMany({
    where,
    select: scanSelect,
    orderBy: { updatedAt: "desc" },
    take: 80,
  });
}

/** Drop saved OMR rows for registration numbers leaving the school roster. */
export function deleteOmScansByRolls(schoolId: string, rollNos: string[]) {
  const rolls = [...new Set(rollNos.map((roll) => roll.trim()).filter(Boolean))];
  if (rolls.length === 0) return Promise.resolve({ count: 0 });
  return prisma.omScan.deleteMany({
    where: {
      schoolId,
      OR: rolls.map((rollNo) => ({ rollNo: { equals: rollNo, mode: "insensitive" as const } })),
    },
  });
}

/**
 * Drop one student's saved OMR(s) for a class test. Registered students match by roll;
 * blank-roll (name-only) scans match by name, picking the `matchIndex`-th like the result row.
 */
export async function deleteClassScansForStudent(
  filter: ClassScanFilter,
  who: { rollNo: string; studentName?: string; matchIndex?: number },
) {
  const where = classScanWhere(filter);
  const roll = who.rollNo.trim();
  if (roll && !isSharedBlankRoll(roll)) {
    return prisma.omScan.deleteMany({
      where: { ...where, rollNo: { equals: roll, mode: "insensitive" } },
    });
  }
  const name = who.studentName?.trim();
  if (!name) return { count: 0 };
  const scans = await prisma.omScan.findMany({
    where: { ...where, rollNo: "", studentName: { equals: name, mode: "insensitive" } },
    select: { id: true },
    orderBy: { updatedAt: "desc" },
  });
  const scan = scans[who.matchIndex ?? 0] ?? scans[0];
  if (!scan) return { count: 0 };
  return prisma.omScan.deleteMany({ where: { id: scan.id } });
}

/** Drop every saved OMR of a class test (when that class result is deleted). */
export function deleteClassScans(filter: ClassScanFilter) {
  return prisma.omScan.deleteMany({ where: classScanWhere(filter) });
}

/** Drop every saved OMR of a test across all classes (when the whole result set is deleted). */
export function deleteTestScans(filter: { schoolId: string; testNumber: number; program?: string }) {
  return prisma.omScan.deleteMany({
    where: {
      schoolId: filter.schoolId,
      answerKey: {
        testNumber: filter.testNumber,
        ...(filter.program ? { programCode: filter.program } : {}),
      },
    },
  });
}

export function deleteOmScansByClass(schoolId: string, classLevel: number) {
  return prisma.omScan.deleteMany({ where: { schoolId, classLevel } });
}
