"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { ADMIN_BASE_PATH, SCHOOL_BASE_PATH } from "@/constants/auth";
import { subjectsForClassLevel } from "@/features/schools/constants";
import { ApiError } from "@/services/api-client";
import * as programService from "@/services/programs";
import * as schoolService from "@/services/schools";
import * as sectionService from "@/services/sections";
import { listSchoolClassTeacherSlots } from "@/services/teachers";
import type { SchoolInput, Subject } from "@/types/school";
import type { SectionInput } from "@/types/section";
import type { ClassTeacherSlot } from "@/types/teacher";

function revalidateSections(schoolId?: string) {
  revalidatePath(`${SCHOOL_BASE_PATH}/classes`, "layout");
  revalidatePath(SCHOOL_BASE_PATH, "layout");
  if (schoolId) {
    revalidatePath(`${ADMIN_BASE_PATH}/schools/${schoolId}`, "layout");
  }
}

export async function loadSchoolSectionsAction(): Promise<{
  organization: Awaited<ReturnType<typeof sectionService.listSchoolClassOrganization>>;
  strength: Awaited<ReturnType<typeof sectionService.getSchoolSectionStrength>>;
  classTeacherSlots: ClassTeacherSlot[];
}> {
  try {
    const [organization, strength, classTeacherSlots] = await Promise.all([
      sectionService.listSchoolClassOrganization(),
      sectionService.getSchoolSectionStrength(),
      listSchoolClassTeacherSlots(),
    ]);
    return { organization, strength, classTeacherSlots };
  } catch {
    return {
      organization: { wholeClasses: [], sections: [] },
      strength: { studentStrength: null, used: 0, remaining: null },
      classTeacherSlots: [],
    };
  }
}

export async function createAdminSectionAction(schoolId: string, input: SectionInput) {
  try {
    const result = await sectionService.createAdminSchoolSection(schoolId, input);
    revalidateSections(schoolId);
    return { ok: true as const, result };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) {
      return { ok: false as const, message: error.message };
    }
    return { ok: false as const, message: "Could not create class/section." };
  }
}

/** Set subject access for one program + class on an existing school. */
export async function updateAdminClassSubjectsAction(
  schoolId: string,
  input: {
    programId: string;
    classLevel: number;
    subjects: Subject[];
    /**
     * When moving a section/class to another program, drop this classLevel from the old
     * program only if no sibling section/whole-class still uses it.
     */
    fromProgramId?: string;
    /** Edited section id — excluded when checking whether the old program is still needed. */
    excludeSectionId?: string;
    /** Edited whole-class id — excluded when checking whether the old program is still needed. */
    excludeWholeClassId?: string;
  },
) {
  try {
    const school = await schoolService.getSchool(schoolId);
    if (!school) return { ok: false as const, message: "School not found." };
    if (input.subjects.length === 0) {
      return { ok: false as const, message: "Select at least one subject." };
    }

    const catalog =
      school.schoolPrograms.find((row) => row.programId === input.programId)?.catalogSubjects ??
      (await programService.getProgram(input.programId))?.subjects ??
      [];
    const allowed = new Set(catalog);
    const subjects = [...new Set(input.subjects)].filter(
      (subject) => allowed.size === 0 || allowed.has(subject),
    );
    if (subjects.length === 0) {
      return {
        ok: false as const,
        message:
          allowed.size > 0
            ? "Pick subjects that belong to this program."
            : "Select at least one subject.",
      };
    }
    const fromProgramId =
      input.fromProgramId && input.fromProgramId !== input.programId
        ? input.fromProgramId
        : undefined;

    // The catalog (school.schoolPrograms) can lag the live roster. Always read the
    // roster here so every class currently in use keeps its catalog slot — editing
    // one class must never wipe out another class's program membership below.
    const organization = await sectionService.listAdminSchoolSections(schoolId);

    // Program is per section — keep the old program×class offering while siblings still use it.
    let dropFromProgram = Boolean(fromProgramId);
    if (fromProgramId) {
      const siblingsRemain =
        organization.sections.some(
          (row) =>
            row.programId === fromProgramId &&
            row.classLevel === input.classLevel &&
            row.id !== input.excludeSectionId,
        ) ||
        organization.wholeClasses.some(
          (row) =>
            row.programId === fromProgramId &&
            row.classLevel === input.classLevel &&
            row.id !== input.excludeWholeClassId,
        );
      dropFromProgram = !siblingsRemain;
    }

    const targetProgram = school.schoolPrograms.find((row) => row.programId === input.programId);
    const targetIsCustom = (targetProgram?.type ?? "REGULAR") === "CUSTOMIZED";
    const customizedProgramIds = new Set(
      school.schoolPrograms
        .filter((program) => (program.type ?? "REGULAR") === "CUSTOMIZED")
        .map((program) => program.programId),
    );

    // Seed every program×class slot from the existing catalog first.
    const byProgram = new Map<string, Map<number, Subject[]>>();
    for (const program of school.schoolPrograms) {
      if (customizedProgramIds.has(program.programId)) continue;
      byProgram.set(
        program.programId,
        new Map(program.classes.map((row) => [row.classLevel, row.subjects] as const)),
      );
    }

    // Then fill in any slot the live roster uses but the catalog is missing —
    // this is what keeps other classes' programs from disappearing on save.
    const fallbackSubjects = (classLevel: number) => subjectsForClassLevel(classLevel) as Subject[];
    function ensureSlot(programId: string, classLevel: number, rowSubjects: Subject[] | undefined) {
      if (customizedProgramIds.has(programId)) return;
      let byClass = byProgram.get(programId);
      if (!byClass) {
        byClass = new Map<number, Subject[]>();
        byProgram.set(programId, byClass);
      }
      if (byClass.has(classLevel)) return;
      const rowCatalog = rowSubjects?.length ? rowSubjects : undefined;
      byClass.set(classLevel, rowCatalog ?? fallbackSubjects(classLevel));
    }
    for (const row of organization.sections) {
      ensureSlot(row.programId, row.classLevel, row.subjects as Subject[] | undefined);
    }
    for (const row of organization.wholeClasses) {
      ensureSlot(row.programId, row.classLevel, undefined);
    }

    // Apply this edit on top of the now-complete snapshot.
    if (dropFromProgram && fromProgramId) {
      byProgram.get(fromProgramId)?.delete(input.classLevel);
    }
    if (!targetIsCustom) {
      let byClass = byProgram.get(input.programId);
      if (!byClass) {
        byClass = new Map<number, Subject[]>();
        byProgram.set(input.programId, byClass);
      }
      byClass.set(input.classLevel, subjects);
    }

    const programs: SchoolInput["programs"] = [...byProgram.entries()]
      .map(([programId, byClass]) => ({
        programId,
        classes: [...byClass.entries()]
          .map(([classLevel, nextSubjects]) => ({
            classLevel,
            subjects: nextSubjects,
          }))
          .sort((a, b) => a.classLevel - b.classLevel),
      }))
      .filter((row) => row.classes.length > 0);

    await schoolService.updateSchool(schoolId, { programs } as SchoolInput);

    revalidateSections(schoolId);
    return { ok: true as const };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) {
      return { ok: false as const, message: error.message };
    }
    return { ok: false as const, message: "Could not update subject access." };
  }
}

export async function deleteAdminSectionAction(schoolId: string, id: string) {
  try {
    await sectionService.deleteAdminSchoolSection(schoolId, id);
    revalidateSections(schoolId);
    return { ok: true as const };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) {
      return { ok: false as const, message: error.message };
    }
    return { ok: false as const, message: "Could not delete section." };
  }
}

export async function updateAdminSectionAction(
  schoolId: string,
  id: string,
  input: Partial<SectionInput>,
) {
  try {
    const section = await sectionService.updateAdminSchoolSection(schoolId, id, input);
    revalidateSections(schoolId);
    return { ok: true as const, section };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) {
      return { ok: false as const, message: error.message };
    }
    return { ok: false as const, message: "Could not update section." };
  }
}

export async function updateAdminWholeClassAction(
  schoolId: string,
  id: string,
  input: { programId?: string; studentCount?: number; examPattern?: string },
) {
  try {
    const row = await sectionService.updateAdminSchoolWholeClass(schoolId, id, input);
    revalidateSections(schoolId);
    return { ok: true as const, class: row };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) {
      return { ok: false as const, message: error.message };
    }
    return { ok: false as const, message: "Could not update class." };
  }
}
