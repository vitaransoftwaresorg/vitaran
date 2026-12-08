import { subjectsForSchoolClass } from "@/features/students/report-subjects";
import type { SchoolProgramOffering } from "@/types/program";
import type { Student } from "@/types/student";
import type { TeacherAccount, TeacherAssignment } from "@/types/teacher";

function foldSubject(value: string) {
  return value.trim().toUpperCase();
}

export function isClassTeacherOfStudent(
  teacher: Pick<TeacherAccount, "classTeacherSections">,
  student: Pick<Student, "programCode" | "classLevel" | "sectionId">,
) {
  return (teacher.classTeacherSections ?? []).some((slot) => {
    if (slot.programCode !== student.programCode || slot.classLevel !== student.classLevel) {
      return false;
    }
    if (slot.kind === "section") {
      return Boolean(slot.sectionId) && slot.sectionId === student.sectionId;
    }
    return student.sectionId == null;
  });
}

export function assignedSubjectsForClass(
  teacher: Pick<TeacherAccount, "assignments">,
  student: Pick<Student, "programCode" | "classLevel">,
): string[] {
  return [
    ...new Set(
      teacher.assignments
        .filter(
          (row) =>
            row.programCode === student.programCode && row.classLevel === student.classLevel,
        )
        .map((row) => String(row.subject)),
    ),
  ];
}

/**
 * Class teacher → every subject for that class.
 * Subject teacher → only assigned subjects.
 */
export function subjectsVisibleToTeacher(
  teacher: TeacherAccount,
  student: Pick<Student, "programId" | "programCode" | "classLevel" | "sectionId">,
  schoolPrograms?: SchoolProgramOffering[],
): string[] {
  const all = subjectsForSchoolClass(
    schoolPrograms ?? teacher.school.schoolPrograms,
    student.classLevel,
    student.programId,
  );
  if (isClassTeacherOfStudent(teacher, student)) return all;

  const assigned = assignedSubjectsForClass(teacher, student);
  if (!assigned.length) return [];
  const assignedFolded = new Set(assigned.map(foldSubject));
  const fromClass = all.filter((subject) => assignedFolded.has(foldSubject(subject)));
  return fromClass.length ? fromClass : assigned;
}

/** Expand class-teacher slots to full class subjects for resources menus. */
export function teacherResourceAssignments(teacher: TeacherAccount): TeacherAssignment[] {
  const byKey = new Map<string, TeacherAssignment>();
  for (const row of teacher.assignments) {
    byKey.set(`${row.programCode}:${row.classLevel}:${foldSubject(String(row.subject))}`, row);
  }
  for (const slot of teacher.classTeacherSections ?? []) {
    const subjects = subjectsForSchoolClass(
      teacher.school.schoolPrograms,
      slot.classLevel,
      slot.programId,
    );
    for (const subject of subjects) {
      const key = `${slot.programCode}:${slot.classLevel}:${foldSubject(subject)}`;
      if (byKey.has(key)) continue;
      byKey.set(key, {
        programId: slot.programId,
        programCode: slot.programCode,
        programName: slot.programName,
        classLevel: slot.classLevel,
        subject: subject as TeacherAssignment["subject"],
      });
    }
  }
  return [...byKey.values()];
}
