import type { Prisma } from "../generated/prisma/client.js";
import { SchoolType } from "../generated/prisma/enums.js";
import * as schoolClassRepository from "../repositories/school-class.repository.js";
import * as sectionRepository from "../repositories/section.repository.js";
import { subjectsForClassLevel } from "../utils/subject.js";
import type { SchoolAccountDto } from "./school.service.js";
import type { TeacherAccountDto } from "./teacher.service.js";

/** Signed-in school or teacher — one place for content RBAC. */
export type ContentActor =
  | { kind: "school"; school: SchoolAccountDto }
  | { kind: "teacher"; teacher: TeacherAccountDto };

export type ProgramClassSlot = {
  programCode: string;
  classLevel: number;
};

export function contentSchool(
  actor: ContentActor,
): Pick<SchoolAccountDto, "id" | "type" | "programCodes" | "schoolPrograms"> {
  return actor.kind === "school" ? actor.school : actor.teacher.school;
}

function ownershipFilter(
  school: Pick<SchoolAccountDto, "id" | "type">,
): Prisma.AnswerKeyWhereInput {
  return school.type === SchoolType.CUSTOMIZED
    ? { schoolId: school.id }
    : { type: SchoolType.REGULAR };
}

/** One OR branch per enrolled/assigned program+class — avoids cross-program class leaks. */
function programClassSlots(
  slots: Array<{ programCode: string; classLevel: number }>,
): Prisma.AnswerKeyWhereInput[] {
  const seen = new Set<string>();
  const branches: Prisma.AnswerKeyWhereInput[] = [];
  for (const slot of slots) {
    const key = `${slot.programCode}:${slot.classLevel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    branches.push({ programCode: slot.programCode, classLevel: slot.classLevel });
  }
  return branches;
}

function customProgramCodes(
  school: Pick<SchoolAccountDto, "schoolPrograms">,
) {
  return school.schoolPrograms
    .filter((row) => row.type === SchoolType.CUSTOMIZED)
    .map((row) => row.programCode);
}

/** Keys live on the customized program code even if the teacher is assigned to a regular offering. */
function withCustomProgramSlots(
  school: Pick<SchoolAccountDto, "schoolPrograms">,
  slots: Array<{ programCode: string; classLevel: number }>,
) {
  const custom = customProgramCodes(school);
  if (custom.length === 0) return slots;
  return [
    ...slots,
    ...slots.flatMap((slot) =>
      custom.map((programCode) => ({ programCode, classLevel: slot.classLevel })),
    ),
  ];
}

function slotKey(slot: ProgramClassSlot) {
  return `${slot.programCode}:${slot.classLevel}`;
}

/** Programs & classes — enrolled program × class levels. */
export function schoolOfferingSlots(
  school: Pick<SchoolAccountDto, "schoolPrograms">,
): ProgramClassSlot[] {
  return school.schoolPrograms.flatMap((program) =>
    program.classes.map((cls) => ({
      programCode: program.programCode,
      classLevel: cls.classLevel,
    })),
  );
}

/** Classes & sections — admin-created whole classes and sections. */
export async function loadOrganizationSlots(schoolId: string): Promise<ProgramClassSlot[]> {
  const [wholeClasses, sections] = await Promise.all([
    schoolClassRepository.listSchoolClassesBySchool(schoolId),
    sectionRepository.listSectionsBySchool(schoolId),
  ]);
  return [
    ...wholeClasses.map((row) => ({
      programCode: row.program.code,
      classLevel: row.classLevel,
    })),
    ...sections.map((row) => ({
      programCode: row.program.code,
      classLevel: row.classLevel,
    })),
  ];
}

function intersectSlots(
  left: ProgramClassSlot[],
  right: ProgramClassSlot[],
): ProgramClassSlot[] {
  const allowed = new Set(right.map(slotKey));
  return left.filter((slot) => allowed.has(slotKey(slot)));
}

/**
 * Content the actor may see:
 * school  → Programs & classes ∩ Classes & sections
 * teacher → that set ∩ assignments / class-teacher slots
 */
export async function resolveContentSlots(actor: ContentActor): Promise<ProgramClassSlot[]> {
  const school = contentSchool(actor);
  const offerings = schoolOfferingSlots(school);
  const organization = await loadOrganizationSlots(school.id);
  let slots = intersectSlots(offerings, organization);

  if (actor.kind === "teacher") {
    const teacherSlots = teacherProgramSlots(actor.teacher).map((row) => ({
      programCode: row.programCode,
      classLevel: row.classLevel,
    }));
    slots = intersectSlots(slots, teacherSlots);
  }

  return slots;
}

export async function buildAnswerKeyAccessFilter(
  actor: ContentActor,
): Promise<Prisma.AnswerKeyWhereInput> {
  const school = contentSchool(actor);
  const ownership = ownershipFilter(school);
  const slots = programClassSlots(
    withCustomProgramSlots(school, await resolveContentSlots(actor)),
  );
  if (slots.length === 0) return { id: { in: [] } };
  // Include unpublished — portals show them as "Not Published".
  return { ...ownership, OR: slots };
}

/** @deprecated Prefer buildAnswerKeyAccessFilter (async, org-aware). */
export function answerKeyAccessFilter(actor: ContentActor): Prisma.AnswerKeyWhereInput {
  const school = contentSchool(actor);
  const ownership = ownershipFilter(school);

  if (actor.kind === "teacher") {
    const slots = programClassSlots(
      withCustomProgramSlots(school, [
        ...actor.teacher.assignments.map((row) => ({
          programCode: row.programCode,
          classLevel: row.classLevel,
        })),
        ...actor.teacher.classTeacherSections.map((row) => ({
          programCode: row.programCode,
          classLevel: row.classLevel,
        })),
      ]),
    );
    if (slots.length === 0) return { id: { in: [] } };
    return { ...ownership, OR: slots };
  }

  const slots = programClassSlots(
    withCustomProgramSlots(
      school,
      school.schoolPrograms.flatMap((program) =>
        program.classes.map((cls) => ({
          programCode: program.programCode,
          classLevel: cls.classLevel,
        })),
      ),
    ),
  );
  if (slots.length === 0) return { id: { in: [] } };
  return { ...ownership, OR: slots };
}

export type StudentScope = {
  programCode: string;
  programId?: string;
  classLevel: number;
  sectionId: string | null;
};

function fold(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function teacherProgramSlots(teacher: TeacherAccountDto) {
  return [
    ...teacher.assignments.map((row) => ({
      programCode: row.programCode,
      programName: row.programName,
      classLevel: row.classLevel,
    })),
    ...teacher.classTeacherSections.map((row) => ({
      programCode: row.programCode,
      programName: row.programName,
      classLevel: row.classLevel,
    })),
  ];
}

function classTeacherSlotFor(teacher: TeacherAccountDto, student: StudentScope) {
  return teacher.classTeacherSections.find((slot) => {
    if (slot.programCode !== student.programCode || slot.classLevel !== student.classLevel) {
      return false;
    }
    if (slot.kind === "section") return Boolean(slot.sectionId) && slot.sectionId === student.sectionId;
    return student.sectionId == null;
  });
}

export function isClassTeacherOf(teacher: TeacherAccountDto, student: StudentScope) {
  return classTeacherSlotFor(teacher, student) != null;
}

/** Section class teacher → that section's subjects; class-level CT → the class offering. */
function classTeacherSlotSubjects(
  teacher: TeacherAccountDto,
  slot: TeacherAccountDto["classTeacherSections"][number],
): string[] {
  if (slot.kind === "section" && slot.subjects?.length) {
    return [...new Set(slot.subjects.map((subject) => String(subject)))];
  }
  return classSubjectsForProgram(teacher.school.schoolPrograms, slot.programCode, slot.classLevel);
}

export function assignedSubjects(
  teacher: TeacherAccountDto,
  student: Pick<StudentScope, "programCode" | "classLevel">,
): string[] {
  return [
    ...new Set(
      teacher.assignments
        .filter(
          (row) =>
            row.programCode === student.programCode && row.classLevel === student.classLevel,
        )
        .map((row) => row.subject),
    ),
  ];
}

/** Class setup subjects for a program+class (offerings → catalog → band defaults). */
export function classSubjectsForProgram(
  schoolPrograms: Array<{
    programCode: string;
    catalogSubjects?: string[];
    classes: Array<{ classLevel: number; subjects: string[] }>;
  }>,
  programCode: string,
  classLevel: number,
): string[] {
  const program = schoolPrograms.find((row) => row.programCode === programCode);
  if (program) {
    const fromClass = program.classes.find((row) => row.classLevel === classLevel)?.subjects ?? [];
    if (fromClass.length) return [...new Set(fromClass.map((subject) => String(subject)))];
    if (program.catalogSubjects?.length) {
      return [...new Set(program.catalogSubjects.map((subject) => String(subject)))];
    }
  }
  return subjectsForClassLevel(classLevel);
}

/**
 * Class teacher → every subject for that class.
 * Subject teacher → only assigned subjects.
 */
export function subjectsVisibleToTeacher(
  teacher: TeacherAccountDto,
  student: StudentScope,
): string[] {
  const slot = classTeacherSlotFor(teacher, student);
  if (slot) return classTeacherSlotSubjects(teacher, slot);
  return assignedSubjects(teacher, student);
}

/** program:class:SUBJECT keys for resources (CT expands to all class subjects). */
export function teacherResourceSubjectKeys(teacher: TeacherAccountDto): Set<string> {
  const keys = new Set<string>();
  for (const row of teacher.assignments) {
    keys.add(`${row.programCode}:${row.classLevel}:${String(row.subject).toUpperCase()}`);
  }
  for (const slot of teacher.classTeacherSections) {
    for (const subject of classTeacherSlotSubjects(teacher, slot)) {
      keys.add(`${slot.programCode}:${slot.classLevel}:${String(subject).toUpperCase()}`);
    }
  }
  return keys;
}

export function teacherCanAccessStudent(teacher: TeacherAccountDto, student: StudentScope) {
  return isClassTeacherOf(teacher, student) || assignedSubjects(teacher, student).length > 0;
}

export function resultSetAccessFilter(actor: ContentActor): Prisma.ResultSetWhereInput {
  // Include unpublished sets — portals show them as "Not Published".
  return { schoolId: contentSchool(actor).id };
}

export function resultSetMatchesProgram(
  set: { programCode: string | null; programName: string | null },
  programs: Array<{ programCode: string; programName?: string }>,
) {
  return programs.some((slot) => {
    if (set.programCode && set.programCode === slot.programCode) return true;
    return Boolean(
      set.programName && slot.programName && fold(set.programName) === fold(slot.programName),
    );
  });
}

export function resultSetVisibleToTeacher(
  teacher: TeacherAccountDto,
  set: { programCode: string | null; programName: string | null },
) {
  return resultSetMatchesProgram(set, teacherProgramSlots(teacher));
}

export function resultSetVisibleToSchool(
  set: { programCode: string | null; programName: string | null },
  slots: ProgramClassSlot[],
  school: Pick<SchoolAccountDto, "schoolPrograms">,
) {
  if (slots.length === 0) return false;
  const programs = school.schoolPrograms
    .filter((program) => slots.some((slot) => slot.programCode === program.programCode))
    .map((program) => ({ programCode: program.programCode, programName: program.programName }));
  return resultSetMatchesProgram(set, programs);
}

/** Teachers only see sheets for their assigned classes; schools see offering∩org classes. */
export function resultSheetClassFilter(
  actor: ContentActor,
  contentSlots?: ProgramClassSlot[],
): number[] | null {
  if (actor.kind === "teacher") return teacherClassLevels(actor.teacher);
  if (!contentSlots) return null;
  return [...new Set(contentSlots.map((slot) => slot.classLevel))];
}

export function teacherSubjects(teacher: TeacherAccountDto): string[] {
  const fromAssignments = teacher.assignments.map((row) => String(row.subject));
  const fromClassTeacher = teacher.classTeacherSections.flatMap((slot) =>
    classTeacherSlotSubjects(teacher, slot),
  );
  return [...new Set([...fromAssignments, ...fromClassTeacher])];
}

export function teacherClassLevels(teacher: TeacherAccountDto): number[] {
  return [...new Set(teacherProgramSlots(teacher).map((row) => row.classLevel))];
}
