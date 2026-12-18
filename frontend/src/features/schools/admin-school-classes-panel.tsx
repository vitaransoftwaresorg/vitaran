"use client";

import { memo, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GraduationCap, Loader2, Pencil, Plus, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { matchesSearch, TableSearch } from "@/components/shared/table-search";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  EXAM_PATTERN_OPTIONS,
  examPatternOptionsForClassLevel,
  isExamPattern,
} from "@/features/scan/exam-pattern";
import {
  programDisplayName,
  subjectLabel,
  subjectsForClassLevel,
} from "@/features/schools/constants";
import {
  createAdminSectionAction,
  deleteAdminSectionAction,
  updateAdminClassSubjectsAction,
  updateAdminSectionAction,
  updateAdminWholeClassAction,
} from "@/features/schools/section-actions";
import { capitalizeWords } from "@/features/schools/schema";
import {
  DEFAULT_SECTION_SEATS,
  rosterCountForClass,
  rosterCountLabel,
  STUDENTS_PATH,
} from "@/features/students/school-roster";
import { useResetOnScopeChange } from "@/hooks/use-reset-on-scope-change";
import { cn } from "@/lib/utils";
import type { SchoolProgramOffering } from "@/types/program";
import type { Subject } from "@/types/school";
import type { ClassOrganization, ExamPattern, SectionInput } from "@/types/section";
import type { SchoolStudentCounts } from "@/types/student";
import type { ClassTeacherSlot } from "@/types/teacher";

const linkBtn =
  "inline-flex items-center gap-1.5 font-medium text-brand-900 transition-colors hover:text-brand-700 hover:underline";

const EMPTY = "—";

/** Section label only — e.g. MAHI not -MAHI or 6-MAHI. */
function normalizeSectionInput(value: string) {
  return value
    .trim()
    .replace(/^-+/, "")
    .replace(/^\d{1,2}-+/, "")
    .trim()
    .toUpperCase();
}

function asExamPattern(
  value: string | undefined | null,
  classLevel?: number,
): ExamPattern {
  const allowed = isExamPattern(value ?? "") ? (value as ExamPattern) : null;
  if (allowed) {
    if (classLevel == null) return allowed;
    const forLevel = examPatternOptionsForClassLevel(classLevel);
    if (forLevel.some((row) => row.value === allowed)) return allowed;
  }
  return classLevel != null && classLevel <= 5 ? "MS" : "MPCB";
}

function examPatternLabel(value: string) {
  return EXAM_PATTERN_OPTIONS.find((row) => row.value === value)?.label ?? value;
}

type ClassRow = {
  key: string;
  kind: "section" | "whole";
  id: string;
  classLevel: number;
  section: string;
  programId: string;
  programName: string;
  examPattern: ExamPattern;
  subjects: Subject[];
  teacherId: string | null;
  teacherName: string | null;
  draft?: boolean;
};

export type DeferredClassCreate = SectionInput & {
  draftId: string;
  programName: string;
  subjects: Subject[];
};

export type DeferredClassChanges = {
  creates: DeferredClassCreate[];
  deleteSectionIds: string[];
};

type AdminSchoolClassesPanelProps = {
  schoolId?: string;
  /** Used so customized programs named after the school show as "Custom program". */
  schoolName?: string;
  schoolPrograms: SchoolProgramOffering[];
  organization: ClassOrganization;
  classTeacherSlots: ClassTeacherSlot[];
  seatsUsedLabel: string;
  teachersHref: string;
  /** Panel heading — default Programs & classes. */
  heading?: string;
  /** Nest under an existing form section (no outer card / title). */
  embedded?: boolean;
  /** View-only (school profile) — edits happen on the school edit page. */
  readOnly?: boolean;
  /** School seat limit budget (roster vs ceiling) — shown in the header only. */
  strength?: { studentStrength: number | null; used: number };
  /** ACTIVE roster counts (same list Students / Results use). */
  rosterCounts?: SchoolStudentCounts | null;
  /** When deferred, Add/Delete stay local until school Save. */
  persist?: "immediate" | "deferred";
  /** Restored class drafts after refresh (registration form). */
  initialCreates?: DeferredClassCreate[];
  initialDeletes?: string[];
  onDeferredChange?: (changes: DeferredClassChanges) => void;
  /** Called when Add class sets subject access for a program + class. */
  onSubjectAccessChange?: (
    programId: string,
    classLevel: number,
    subjects: Subject[],
  ) => void;
};

export const AdminSchoolClassesPanel = memo(function AdminSchoolClassesPanel({
  schoolId,
  schoolName = "",
  schoolPrograms,
  organization,
  classTeacherSlots,
  seatsUsedLabel,
  teachersHref,
  heading = "Programs & classes",
  embedded = false,
  readOnly = false,
  rosterCounts = null,
  persist = "immediate",
  initialCreates = [],
  initialDeletes = [],
  onDeferredChange,
  onSubjectAccessChange,
}: AdminSchoolClassesPanelProps) {
  const deferred = persist === "deferred";
  const canEdit = !readOnly;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [creating, setCreating] = useState(false);
  const [classLevel, setClassLevel] = useState("");
  const [name, setName] = useState("");
  const [programId, setProgramId] = useState("");
  const [examPattern, setExamPattern] = useState<ExamPattern | "">("");
  const [selectedSubjects, setSelectedSubjects] = useState<Subject[]>([]);
  const [errors, setErrors] = useState<
    Partial<Record<"classLevel" | "programId" | "name" | "subjects" | "examPattern", string>>
  >({});
  const [editing, setEditing] = useState<ClassRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editProgramId, setEditProgramId] = useState("");
  const [editExamPattern, setEditExamPattern] = useState<ExamPattern>("MPCB");
  const [editSubjects, setEditSubjects] = useState<Subject[]>([]);
  const [editErrors, setEditErrors] = useState<
    Partial<Record<"name" | "subjects" | "programId", string>>
  >({});
  const [draftCreates, setDraftCreates] = useState<DeferredClassCreate[]>(initialCreates);
  const [draftDeletes, setDraftDeletes] = useState<string[]>(initialDeletes);

  const onDeferredChangeRef = useRef(onDeferredChange);
  onDeferredChangeRef.current = onDeferredChange;

  useEffect(() => {
    if (!deferred) return;
    onDeferredChangeRef.current?.({
      creates: draftCreates,
      deleteSectionIds: draftDeletes,
    });
  }, [deferred, draftCreates, draftDeletes]);

  const classCtByKey = useMemo(() => {
    const map = new Map<string, ClassTeacherSlot>();
    for (const slot of classTeacherSlots) {
      if (slot.kind === "class") {
        map.set(`${slot.programId}:${slot.classLevel}`, slot);
      }
    }
    return map;
  }, [classTeacherSlots]);

  /** When type flips to Customized, map leftover Regular roster rows onto the school program. */
  function resolveProgram(programId: string, classLevel: number) {
    const exact = schoolPrograms.find((row) => row.programId === programId);
    if (exact) return exact;
    const covering = schoolPrograms.filter(
      (row) =>
        row.classes.some((cls) => cls.classLevel === classLevel) ||
        (classLevel >= row.classFrom && classLevel <= row.classTo),
    );
    if (covering.length === 1) return covering[0];
    if (schoolPrograms.length === 1) return schoolPrograms[0];
    return undefined;
  }

  function accessSubjects(programId: string, classLevel: number, fallback: Subject[] = []): Subject[] {
    const program = resolveProgram(programId, classLevel);
    const fromOffering =
      program?.classes.find((row) => row.classLevel === classLevel)?.subjects ?? [];
    return fromOffering.length > 0 ? fromOffering : fallback;
  }

  /**
   * Subject access checklist — program catalog ∩ class band
   * (1–5 → Maths/Science, 6+ → MPCB).
   */
  function allSubjectsFor(programId: string, classLevel: number): Subject[] {
    const program =
      resolveProgram(programId, classLevel) ??
      schoolPrograms.find((row) => row.programId === programId);
    const catalog = (program?.catalogSubjects ?? []) as Subject[];
    const band = subjectsForClassLevel(classLevel) as Subject[];
    if (catalog.length === 0) return [...new Set(band)];
    const allowed = new Set(catalog);
    const filtered = band.filter((subject) => allowed.has(subject));
    // Prefer class-band subjects that exist on the program (Primary → Maths/Science).
    return filtered.length > 0 ? filtered : [...new Set(catalog)];
  }

  const [query, setQuery] = useState("");
  useResetOnScopeChange(schoolId ?? "new-school", () => setQuery(""));

  const classRows: ClassRow[] = useMemo(() => {
    // When a class has sections, section seats are the count — hide whole-class rows for that level.
    const levelsWithSections = new Set([
      ...organization.sections
        .filter((section) => !draftDeletes.includes(section.id))
        .map((section) => section.classLevel),
      ...draftCreates.map((row) => row.classLevel),
    ]);
    const rows: ClassRow[] = [
      ...organization.wholeClasses
        .filter((row) => !levelsWithSections.has(row.classLevel))
        .map((row) => {
          const program = resolveProgram(row.programId, row.classLevel);
          const programId = program?.programId ?? row.programId;
          const ct =
            classCtByKey.get(`${programId}:${row.classLevel}`) ??
            classCtByKey.get(`${row.programId}:${row.classLevel}`);
          return {
            key: `w-${row.id}`,
            kind: "whole" as const,
            id: row.id,
            classLevel: row.classLevel,
            section: "A",
            programId,
            programName: program?.programName ?? row.programName,
            examPattern: asExamPattern(row.examPattern, row.classLevel),
            subjects: accessSubjects(programId, row.classLevel),
            teacherId: ct?.teacherId ?? null,
            teacherName: ct?.teacherName ?? null,
          };
        }),
      ...organization.sections
        .filter((section) => !draftDeletes.includes(section.id))
        .map((section) => {
          const program = resolveProgram(section.programId, section.classLevel);
          const programId = program?.programId ?? section.programId;
          return {
            key: `s-${section.id}`,
            kind: "section" as const,
            id: section.id,
            classLevel: section.classLevel,
            section: section.name,
            programId,
            programName: program?.programName ?? section.programName,
            examPattern: asExamPattern(section.examPattern, section.classLevel),
            subjects: section.subjects?.length
              ? section.subjects
              : accessSubjects(programId, section.classLevel),
            teacherId: section.classTeacher?.teacherId ?? null,
            teacherName: section.classTeacher?.name ?? null,
          };
        }),
      ...draftCreates.map((row) => {
        const program = resolveProgram(row.programId, row.classLevel);
        const programId = program?.programId ?? row.programId;
        return {
          key: row.draftId,
          kind: "section" as const,
          id: row.draftId,
          classLevel: row.classLevel,
          section: row.name?.trim() || "A",
          programId,
          programName: program?.programName ?? row.programName,
          examPattern: asExamPattern(row.examPattern, row.classLevel),
          subjects: row.subjects.length > 0 ? row.subjects : accessSubjects(programId, row.classLevel),
          teacherId: null,
          teacherName: null,
          draft: true,
        };
      }),
    ];
    return rows.sort(
      (a, b) =>
        a.classLevel - b.classLevel ||
        a.section.localeCompare(b.section) ||
        a.programName.localeCompare(b.programName),
    );
    // accessSubjects closes over schoolPrograms
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organization, classCtByKey, draftCreates, draftDeletes, schoolPrograms]);

  /**
   * Program×class offering = these subjects ∪ every other section of that program+class,
   * so saving one section never strips a sibling's subjects (or its teachers' assignments).
   */
  function offeringSubjectsWith(
    programId: string,
    classLevel: number,
    subjects: Subject[],
    excludeKey?: string,
  ): Subject[] {
    const merged = new Set(subjects);
    for (const row of classRows) {
      if (row.key === excludeKey) continue;
      if (row.programId !== programId || row.classLevel !== classLevel) continue;
      for (const subject of row.subjects) merged.add(subject);
    }
    return [...merged];
  }

  const filteredRows = useMemo(
    () =>
      classRows.filter((row) =>
        matchesSearch(
          query,
          row.classLevel,
          row.section,
          row.programName,
          row.teacherName,
          ...row.subjects.map((subject) => subjectLabel(subject)),
        ),
      ),
    [classRows, query],
  );

  const programsForEdit = useMemo(() => {
    if (!editing) return [];
    return schoolPrograms.filter(
      (row) =>
        row.programId === editing.programId ||
        row.classes.some((cls) => cls.classLevel === editing.classLevel) ||
        (editing.classLevel >= row.classFrom && editing.classLevel <= row.classTo),
    );
  }, [editing, schoolPrograms]);

  const editAvailableSubjects = useMemo(() => {
    if (!editing || !editProgramId) return [];
    return allSubjectsFor(editProgramId, editing.classLevel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, editProgramId, schoolPrograms]);

  const editProgramSelectItems = useMemo(
    () =>
      programsForEdit.map((row) => ({
        value: row.programId,
        label: programDisplayName(
          { code: row.programCode, name: row.programName },
          schoolName,
        ),
      })),
    [programsForEdit, schoolName],
  );

  // After Customized → Regular, drop stale custom program ids so Select never shows a UUID.
  useEffect(() => {
    if (!editing || !editProgramId) return;
    if (programsForEdit.some((row) => row.programId === editProgramId)) return;
    setEditProgramId(programsForEdit[0]?.programId ?? "");
  }, [editing, editProgramId, programsForEdit]);

  const classOptions = useMemo(() => {
    const levels = new Set<number>();
    for (const program of schoolPrograms) {
      for (const cls of program.classes) levels.add(cls.classLevel);
      // Catalog range (classFrom–classTo) — same as edit, so Add class isn’t missing levels.
      for (let level = program.classFrom; level <= program.classTo; level += 1) {
        levels.add(level);
      }
    }
    return [...levels].sort((a, b) => a - b);
  }, [schoolPrograms]);

  /** Programs that cover this class — checked classes or catalog range (matches edit select). */
  const programsForClass = useMemo(() => {
    const level = Number(classLevel);
    if (!level) return [];
    return schoolPrograms.filter(
      (row) =>
        row.classes.some((cls) => cls.classLevel === level) ||
        (level >= row.classFrom && level <= row.classTo),
    );
  }, [schoolPrograms, classLevel]);

  const availableSubjects = useMemo((): Subject[] => {
    if (!programId || !classLevel) return [];
    return allSubjectsFor(programId, Number(classLevel));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId, classLevel, schoolPrograms]);

  // Only clear picks when Programs & classes checks remove that option — not on
  // every array identity change or when a Select popup closes with null.
  const classOptionsKey = classOptions.join(",");
  const programsForClassKey = programsForClass.map((row) => row.programId).join(",");
  useEffect(() => {
    if (classLevel && !classOptions.includes(Number(classLevel))) {
      setClassLevel("");
      setProgramId("");
      setSelectedSubjects([]);
      return;
    }
    if (
      programId &&
      !programsForClass.some((row) => row.programId === programId)
    ) {
      // Sole program (customized school) — keep Add class usable after type flip.
      if (programsForClass.length === 1) {
        setProgramId(programsForClass[0]!.programId);
      } else {
        setProgramId("");
      }
      setSelectedSubjects([]);
      return;
    }
    if (!programId && programsForClass.length === 1) {
      setProgramId(programsForClass[0]!.programId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional stable keys
  }, [classLevel, classOptionsKey, programId, programsForClassKey]);

  // Reset subject picks when program or class changes — leave unchecked until chosen.
  useEffect(() => {
    setSelectedSubjects([]);
    setErrors((prev) => ({ ...prev, subjects: undefined }));
  }, [programId, classLevel]);

  /** Opens the Students drive for this class — same roster Results uses. */
  function classStudentsHref(level: number, section: string, kind: "section" | "whole") {
    if (!schoolId) return teachersHref;
    const params = new URLSearchParams({
      school: schoolId,
      class: String(level),
    });
    // Whole class → full class roster. Named section keeps a section filter.
    if (kind === "section" && section.trim()) {
      params.set("section", section.trim().toUpperCase());
    }
    return `${STUDENTS_PATH}?${params}`;
  }

  function resetCreate() {
    setClassLevel("");
    setName("");
    setProgramId("");
    setExamPattern("");
    setSelectedSubjects([]);
    setErrors({});
  }

  const createClassLevel = Number(classLevel) || 0;
  const createExamPatternOptions = useMemo(
    () => (createClassLevel ? examPatternOptionsForClassLevel(createClassLevel) : []),
    [createClassLevel],
  );
  const createExamPatternSelectItems = useMemo(
    () => createExamPatternOptions.map((row) => ({ value: row.value, label: row.label })),
    [createExamPatternOptions],
  );
  const editExamPatternOptions = useMemo(
    () =>
      editing
        ? examPatternOptionsForClassLevel(editing.classLevel)
        : examPatternOptionsForClassLevel(6),
    [editing],
  );
  const editExamPatternSelectItems = useMemo(
    () => editExamPatternOptions.map((row) => ({ value: row.value, label: row.label })),
    [editExamPatternOptions],
  );

  function toggleSubject(subject: Subject, checked: boolean) {
    setSelectedSubjects((prev) => {
      if (checked) return prev.includes(subject) ? prev : [...prev, subject];
      return prev.filter((value) => value !== subject);
    });
    setErrors((prev) => ({ ...prev, subjects: undefined }));
  }

  function create() {
    const level = Number(classLevel);
    const nextErrors: typeof errors = {};
    if (!classLevel || !level) nextErrors.classLevel = "Select a class";
    else if (!classOptions.includes(level)) {
      nextErrors.classLevel = "That class is not enabled for this school";
    }
    if (!programId) nextErrors.programId = "Select a program";
    else if (level && !programsForClass.some((row) => row.programId === programId)) {
      nextErrors.programId = "That program is not enabled for the selected class";
    }
    if (!examPattern) nextErrors.examPattern = "Select an exam pattern";
    const subjects = selectedSubjects.filter((subject) => availableSubjects.includes(subject));
    if (programId && subjects.length === 0) {
      nextErrors.subjects = "Select at least one subject from this program";
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setErrors({});

    const sectionName = normalizeSectionInput(name) || "A";
    const programName =
      programsForClass.find((row) => row.programId === programId)?.programName ?? "";
    const pattern = examPattern as ExamPattern;

    if (deferred) {
      const duplicate = classRows.some(
        (row) =>
          row.classLevel === level &&
          row.section.toUpperCase() === sectionName.toUpperCase() &&
          row.programName === programName,
      );
      if (duplicate) {
        setErrors({ name: `Section ${sectionName} already listed for class ${level}` });
        return;
      }
      onSubjectAccessChange?.(programId, level, offeringSubjectsWith(programId, level, subjects));
      setDraftCreates((prev) => [
        ...prev,
        {
          draftId: `draft-${crypto.randomUUID()}`,
          classLevel: level,
          name: sectionName,
          programId,
          programName,
          studentCount: DEFAULT_SECTION_SEATS,
          examPattern: pattern,
          subjects,
        },
      ]);
      toast.success(`Class ${level}-${sectionName} added`);
      setCreating(false);
      resetCreate();
      return;
    }

    if (!schoolId) return;

    startTransition(async () => {
      const offering = offeringSubjectsWith(programId, level, subjects);
      const subjectResult = await updateAdminClassSubjectsAction(schoolId, {
        programId,
        classLevel: level,
        subjects: offering,
      });
      if (!subjectResult.ok) {
        setErrors({ subjects: subjectResult.message });
        return;
      }
      // Keep form offerings in sync so the subjects column does not show "—".
      onSubjectAccessChange?.(programId, level, offering);

      const result = await createAdminSectionAction(schoolId, {
        classLevel: level,
        name: sectionName,
        programId,
        studentCount: DEFAULT_SECTION_SEATS,
        examPattern: pattern,
        subjects,
      });
      if (!result.ok) {
        setErrors({ programId: result.message });
        return;
      }
      if (result.result.kind === "section") {
        toast.success(
          `Section ${result.result.section.classLevel}-${result.result.section.name} created`,
        );
      } else {
        toast.success(`Class ${result.result.class.classLevel}-A created`);
      }
      setCreating(false);
      resetCreate();
      router.refresh();
    });
  }

  function openEdit(row: ClassRow) {
    const programs = schoolPrograms.filter(
      (program) =>
        program.programId === row.programId ||
        program.classes.some((cls) => cls.classLevel === row.classLevel) ||
        (row.classLevel >= program.classFrom && row.classLevel <= program.classTo),
    );
    const nextProgramId = programs.some((program) => program.programId === row.programId)
      ? row.programId
      : (programs[0]?.programId ?? "");
    setEditing(row);
    setEditName(row.section);
    setEditProgramId(nextProgramId);
    setEditExamPattern(row.examPattern);
    setEditSubjects([...row.subjects]);
    setEditErrors({});
  }

  function toggleEditSubject(subject: Subject, checked: boolean) {
    setEditSubjects((prev) => {
      if (checked) return prev.includes(subject) ? prev : [...prev, subject];
      return prev.filter((value) => value !== subject);
    });
    setEditErrors((prev) => ({ ...prev, subjects: undefined }));
  }

  function selectAllEditSubjects() {
    setEditSubjects([...editAvailableSubjects]);
    setEditErrors((prev) => ({ ...prev, subjects: undefined }));
  }

  function clearEditSubjects() {
    setEditSubjects([]);
  }

  function persistClassEdit(
    editingRow: ClassRow,
    sectionName: string,
    nextProgramId: string,
    nextExamPattern: ExamPattern,
    nextSubjects: Subject[],
  ) {
    if (!schoolId) return;
    startTransition(async () => {
      if (editingRow.kind === "section") {
        const result = await updateAdminSectionAction(schoolId, editingRow.id, {
          name: sectionName,
          programId: nextProgramId,
          examPattern: nextExamPattern,
          subjects: nextSubjects,
        });
        if (!result.ok) {
          setEditErrors({ programId: result.message });
          return;
        }
        toast.success(`Section ${editingRow.classLevel}-${sectionName} updated`);
      } else {
        const result = await updateAdminWholeClassAction(schoolId, editingRow.id, {
          programId: nextProgramId,
          examPattern: nextExamPattern,
        });
        if (!result.ok) {
          setEditErrors({ programId: result.message });
          return;
        }
        toast.success(`Class ${editingRow.classLevel}-A updated`);
      }
      setEditing(null);
      router.refresh();
    });
  }

  function saveEdit() {
    if (!editing) return;
    const nextErrors: typeof editErrors = {};
    if (!editProgramId) nextErrors.programId = "Select a program";
    if (editing.kind === "section" && !editName.trim()) {
      nextErrors.name = "Section name is required";
    }
    const subjects = editSubjects.filter((subject) => editAvailableSubjects.includes(subject));
    if (subjects.length === 0) {
      nextErrors.subjects = "Select at least one subject from this program";
    }
    if (Object.keys(nextErrors).length > 0) {
      setEditErrors(nextErrors);
      return;
    }
    setEditErrors({});

    const sectionName = normalizeSectionInput(editName) || "A";
    const nextProgramId = editProgramId;
    const nextProgramName =
      programsForEdit.find((row) => row.programId === nextProgramId)?.programName ??
      editing.programName;

    const offering = offeringSubjectsWith(
      nextProgramId,
      editing.classLevel,
      subjects,
      editing.key,
    );

    if (deferred && (editing.draft || editing.id.startsWith("draft-"))) {
      onSubjectAccessChange?.(nextProgramId, editing.classLevel, offering);
      setDraftCreates((prev) =>
        prev.map((item) =>
          item.draftId === editing.id
            ? {
                ...item,
                name: editing.kind === "section" ? sectionName : item.name,
                programId: nextProgramId,
                programName: nextProgramName,
                examPattern: editExamPattern,
                subjects,
              }
            : item,
        ),
      );
      toast.success("Class updated");
      setEditing(null);
      return;
    }

    if (!schoolId) {
      onSubjectAccessChange?.(nextProgramId, editing.classLevel, offering);
      toast.error("Save the school first, then edit this class");
      return;
    }

    startTransition(async () => {
      const subjectResult = await updateAdminClassSubjectsAction(schoolId, {
        programId: nextProgramId,
        classLevel: editing.classLevel,
        subjects: offering,
        fromProgramId: editing.programId,
        // Only this section/class moves — siblings at the same classLevel keep their program.
        excludeSectionId: editing.kind === "section" ? editing.id : undefined,
        excludeWholeClassId: editing.kind === "whole" ? editing.id : undefined,
      });
      if (!subjectResult.ok) {
        setEditErrors({ subjects: subjectResult.message });
        return;
      }
      onSubjectAccessChange?.(nextProgramId, editing.classLevel, offering);
      persistClassEdit(editing, sectionName, nextProgramId, editExamPattern, subjects);
    });
  }

  function removeSection(row: ClassRow) {
    if (row.kind !== "section") return;
    if (
      !window.confirm(
        `Delete section ${row.classLevel}-${row.section}? Those students and their results and ranks will also be removed. The class stays.`,
      )
    ) {
      return;
    }

    if (deferred) {
      if (row.draft || row.id.startsWith("draft-")) {
        setDraftCreates((prev) => prev.filter((item) => item.draftId !== row.id));
      } else {
        setDraftDeletes((prev) => (prev.includes(row.id) ? prev : [...prev, row.id]));
      }
      toast.success("Section removed");
      return;
    }

    if (!schoolId) return;
    startTransition(async () => {
      const result = await deleteAdminSectionAction(schoolId, row.id);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success("Section deleted");
      router.refresh();
    });
  }

  const studentsSchoolHref = schoolId
    ? `${STUDENTS_PATH}?${new URLSearchParams({ school: schoolId })}`
    : null;

  const classSelectItems = useMemo(
    () =>
      classOptions.map((level) => ({
        value: String(level),
        label: `Class ${level}`,
      })),
    [classOptions],
  );
  const programSelectItems = useMemo(
    () =>
      programsForClass.map((row) => ({
        value: row.programId,
        label: programDisplayName(
          { code: row.programCode, name: row.programName },
          schoolName,
        ),
      })),
    [programsForClass, schoolName],
  );

  const openAddClass = () => {
    resetCreate();
    setCreating(true);
  };

  const addClassButton = canEdit ? (
    <Button
      type="button"
      size="sm"
      className="h-8 gap-1.5"
      disabled={pending || creating || classOptions.length === 0}
      onClick={openAddClass}
    >
      <Plus className="size-3.5" />
      Add class
    </Button>
  ) : null;

  const toolbar = (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3",
        embedded
          ? "pt-1"
          : "border-b border-brand-100 bg-brand-50/60 px-4 py-2.5",
      )}
    >
      {embedded ? (
        <p className="text-xs font-medium text-neutral-500 tabular-nums">{seatsUsedLabel}</p>
      ) : (
        <h2 className="flex items-center gap-2.5 text-sm font-semibold text-brand-950">
          {heading}
        </h2>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        {!embedded ? (
          <span className="font-medium text-neutral-600 tabular-nums">{seatsUsedLabel}</span>
        ) : null}
        {studentsSchoolHref ? (
          <Link
            href={studentsSchoolHref}
            className="font-semibold text-brand-900 transition-colors hover:text-brand-700"
          >
            View students
          </Link>
        ) : null}
        {addClassButton}
      </div>
    </div>
  );

  return (
    <section
      className={
        embedded
          ? "space-y-3"
          : "rounded-xl border border-brand-200 bg-white shadow-[0_4px_16px_-8px_rgb(25_28_95/0.18)]"
      }
    >
      {toolbar}

      <AlertDialog
        open={editing != null}
        onOpenChange={(open) => {
          if (!open && !pending) {
            setEditing(null);
            setEditErrors({});
          }
        }}
      >
        <AlertDialogContent className="sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Edit class</AlertDialogTitle>
            <AlertDialogDescription>
              {editing
                ? `Class ${editing.classLevel}-${editing.kind === "section" ? editName || editing.section : "A"} · ${programDisplayName({ name: editing.programName }, schoolName)}`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-3 py-1">
            {editing?.kind === "section" ? (
              <Field data-invalid={editErrors.name ? true : undefined}>
                <FieldLabel>Section</FieldLabel>
                <Input
                  value={editName}
                  maxLength={32}
                  className="h-9 uppercase"
                  onChange={(e) => {
                    setEditName(normalizeSectionInput(e.currentTarget.value));
                    setEditErrors((prev) => ({ ...prev, name: undefined }));
                  }}
                />
                {editErrors.name ? <FieldError>{editErrors.name}</FieldError> : null}
              </Field>
            ) : null}
            <Field data-invalid={editErrors.programId ? true : undefined}>
              <FieldLabel>Program *</FieldLabel>
              <Select
                value={editProgramId || null}
                items={editProgramSelectItems}
                onValueChange={(value) => {
                  if (value == null) return;
                  setEditProgramId(value);
                  const nextSubjects = allSubjectsFor(value, editing?.classLevel ?? 0);
                  setEditSubjects((prev) => {
                    const kept = prev.filter((subject) => nextSubjects.includes(subject));
                    return kept.length > 0 ? kept : nextSubjects;
                  });
                  setEditErrors((prev) => ({ ...prev, programId: undefined }));
                }}
              >
                <SelectTrigger className="h-9 w-full">
                  <SelectValue placeholder="Select program" />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {programsForEdit.map((row) => (
                    <SelectItem key={row.programId} value={row.programId}>
                      {programDisplayName(
                        { code: row.programCode, name: row.programName },
                        schoolName,
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {editErrors.programId ? <FieldError>{editErrors.programId}</FieldError> : null}
            </Field>
            <Field>
              <FieldLabel>Exam pattern *</FieldLabel>
              <Select
                value={editExamPattern}
                items={editExamPatternSelectItems}
                onValueChange={(value) => {
                  if (value == null || !editing) return;
                  setEditExamPattern(asExamPattern(value, editing.classLevel));
                }}
              >
                <SelectTrigger className="h-9 w-full">
                  <SelectValue placeholder="Select" />
                </SelectTrigger>
                <SelectContent
                  alignItemWithTrigger={false}
                  className="min-w-(--anchor-width) w-auto max-w-[min(100vw-2rem,28rem)]"
                >
                  {editExamPatternOptions.map((row) => (
                    <SelectItem key={row.value} value={row.value} className="whitespace-normal">
                      {row.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-neutral-500">
                Exam pattern is saved for this section only.
                {editing && editing.classLevel <= 5
                  ? " Classes 1–5: Maths, Sciences, or Maths Sciences."
                  : null}
              </p>
            </Field>
            <Field data-invalid={editErrors.subjects ? true : undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel>Subject access</FieldLabel>
                {editAvailableSubjects.length > 0 ? (
                  <div className="flex gap-2 text-xs font-medium">
                    <button
                      type="button"
                      className="text-brand-800 hover:underline"
                      onClick={selectAllEditSubjects}
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="text-neutral-500 hover:underline"
                      onClick={clearEditSubjects}
                    >
                      Clear
                    </button>
                  </div>
                ) : null}
              </div>
              {editAvailableSubjects.length === 0 ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  This program has no subjects configured.
                </p>
              ) : (
                <ul className="grid gap-2 rounded-lg border border-neutral-200 bg-neutral-50/80 px-3 py-2.5 sm:grid-cols-2">
                  {editAvailableSubjects.map((subject) => {
                    const id = `edit-class-subject-${subject}`;
                    return (
                      <li key={subject}>
                        <label htmlFor={id} className="flex cursor-pointer items-center gap-2.5">
                          <input
                            id={id}
                            type="checkbox"
                            className="size-3.5 rounded border-neutral-300 accent-brand-800"
                            checked={editSubjects.includes(subject)}
                            onChange={(event) =>
                              toggleEditSubject(subject, event.target.checked)
                            }
                          />
                          <span className="text-sm font-medium text-neutral-800">
                            {subjectLabel(subject)}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="text-[11px] text-neutral-500">
                {editing?.kind === "section"
                  ? `Subject ticks apply only to Class ${editing.classLevel}-${editing.section}. Other sections keep their own subjects.`
                  : `Subject ticks apply to Class ${editing?.classLevel ?? ""}.`}
              </p>
              {editErrors.subjects ? <FieldError>{editErrors.subjects}</FieldError> : null}
            </Field>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={pending} onClick={saveEdit}>
              {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Save
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={creating}
        onOpenChange={(open) => {
          if (!open && !pending) {
            setCreating(false);
            resetCreate();
          }
        }}
      >
        <AlertDialogContent className="sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Add class</AlertDialogTitle>
            <AlertDialogDescription>
              {classOptions.length === 0
                ? "Select programs and classes first. Options follow those checks."
                : "Pick class and program. After choosing a program, select subjects. Section defaults to A if left blank."}
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="grid gap-3 py-1">
            <Field data-invalid={errors.classLevel ? true : undefined}>
              <FieldLabel>Class</FieldLabel>
              <Select
                value={classLevel || null}
                items={classSelectItems}
                onValueChange={(value) => {
                  if (value == null) return;
                  const level = Number(value);
                  setClassLevel(value);
                  setProgramId((prev) => {
                    if (!prev) return "";
                    return schoolPrograms.some(
                      (row) =>
                        row.programId === prev &&
                        row.classes.some((cls) => cls.classLevel === level),
                    )
                      ? prev
                      : "";
                  });
                  setExamPattern((prev) => {
                    if (!prev) return "";
                    const allowed = examPatternOptionsForClassLevel(level);
                    return allowed.some((row) => row.value === prev) ? prev : "";
                  });
                  setErrors((prev) => ({ ...prev, classLevel: undefined }));
                }}
              >
                <SelectTrigger className="h-9 w-full">
                  <SelectValue placeholder="Select class" />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {classOptions.map((level) => (
                    <SelectItem key={level} value={String(level)}>
                      Class {level}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.classLevel ? <FieldError>{errors.classLevel}</FieldError> : null}
            </Field>

            <Field data-invalid={errors.name ? true : undefined}>
              <FieldLabel>Section</FieldLabel>
              <Input
                value={name}
                className="h-9 uppercase"
                placeholder="A (default)"
                maxLength={32}
                onChange={(e) => setName(normalizeSectionInput(e.currentTarget.value))}
              />
              <p className="text-[11px] text-neutral-500">
                Section name only (A, B, …). Class shows as 6-A on results.
              </p>
              {errors.name ? <FieldError>{errors.name}</FieldError> : null}
            </Field>

            <Field data-invalid={errors.programId ? true : undefined}>
              <FieldLabel>Program</FieldLabel>
              <Select
                value={programId || null}
                items={programSelectItems}
                onValueChange={(value) => {
                  if (value == null) return;
                  setProgramId(value);
                  setErrors((prev) => ({ ...prev, programId: undefined }));
                }}
              >
                <SelectTrigger className="h-9 w-full" disabled={!classLevel}>
                  <SelectValue
                    placeholder={classLevel ? "Select program" : "Pick class first"}
                  />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {programsForClass.map((row) => (
                    <SelectItem key={row.programId} value={row.programId}>
                      {programDisplayName(
                        { code: row.programCode, name: row.programName },
                        schoolName,
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.programId ? <FieldError>{errors.programId}</FieldError> : null}
            </Field>

            <Field data-invalid={errors.examPattern ? true : undefined}>
              <FieldLabel>Exam pattern *</FieldLabel>
              <Select
                value={examPattern || null}
                items={createExamPatternSelectItems}
                disabled={!createClassLevel}
                onValueChange={(value) => {
                  if (value == null) return;
                  setExamPattern(asExamPattern(value, createClassLevel));
                  setErrors((prev) => ({ ...prev, examPattern: undefined }));
                }}
              >
                <SelectTrigger className="h-9 w-full">
                  <SelectValue
                    placeholder={createClassLevel ? "Select" : "Pick class first"}
                  />
                </SelectTrigger>
                <SelectContent
                  alignItemWithTrigger={false}
                  className="min-w-(--anchor-width) w-auto max-w-[min(100vw-2rem,28rem)]"
                >
                  {createExamPatternOptions.map((row) => (
                    <SelectItem key={row.value} value={row.value} className="whitespace-normal">
                      {row.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.examPattern ? (
                <FieldError>{errors.examPattern}</FieldError>
              ) : createClassLevel > 0 && createClassLevel <= 5 ? (
                <p className="text-[11px] text-neutral-500">
                  Classes 1–5: Maths, Sciences, or Maths Sciences.
                </p>
              ) : createClassLevel <= 0 ? (
                <p className="text-[11px] text-neutral-500">Pick a class to see exam patterns.</p>
              ) : null}
            </Field>

            {programId ? (
              <Field data-invalid={errors.subjects ? true : undefined}>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel>Subject access</FieldLabel>
                  {availableSubjects.length > 0 ? (
                    <div className="flex gap-2 text-xs font-medium">
                      <button
                        type="button"
                        className="text-brand-800 hover:underline"
                        onClick={() => {
                          setSelectedSubjects([...availableSubjects]);
                          setErrors((prev) => ({ ...prev, subjects: undefined }));
                        }}
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        className="text-neutral-500 hover:underline"
                        onClick={() => setSelectedSubjects([])}
                      >
                        Clear
                      </button>
                    </div>
                  ) : null}
                </div>
                {availableSubjects.length === 0 ? (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    This program has no subjects configured.
                  </p>
                ) : (
                  <ul className="grid gap-2 rounded-lg border border-neutral-200 bg-neutral-50/80 px-3 py-2.5 sm:grid-cols-2">
                    {availableSubjects.map((subject) => {
                      const id = `add-class-subject-${subject}`;
                      return (
                        <li key={subject}>
                          <label
                            htmlFor={id}
                            className="flex cursor-pointer items-center gap-2.5"
                          >
                            <input
                              id={id}
                              type="checkbox"
                              className="size-3.5 rounded border-neutral-300 accent-brand-800"
                              checked={selectedSubjects.includes(subject)}
                              onChange={(event) =>
                                toggleSubject(subject, event.target.checked)
                              }
                            />
                            <span className="text-sm font-medium text-neutral-800">
                              {subjectLabel(subject)}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {errors.subjects ? <FieldError>{errors.subjects}</FieldError> : null}
              </Field>
            ) : null}

          </div>

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="button" disabled={pending || classOptions.length === 0} onClick={create}>
              {pending ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {deferred ? "Add" : "Create"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {classRows.length === 0 ? (
        <p
          className={cn(
            "px-4 py-8 text-center text-sm text-neutral-500",
            embedded && "rounded-xl border border-dashed border-neutral-200",
          )}
        >
          {readOnly
            ? "No classes set up yet. Edit the school to add classes."
            : "No classes set up yet. Use Add class to create one."}
        </p>
      ) : (
        <div
          className={cn(
            "overflow-x-auto overflow-y-clip",
            embedded && "rounded-xl border border-brand-200 bg-white",
          )}
        >
          <div className="flex flex-col gap-2 border-b border-brand-100 px-3 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4">
            <p className="text-xs font-medium text-neutral-500 tabular-nums">
              {filteredRows.length === classRows.length
                ? `${classRows.length} class${classRows.length === 1 ? "" : "es"}`
                : `${filteredRows.length} of ${classRows.length} classes`}
            </p>
            <TableSearch
              value={query}
              onChange={setQuery}
              placeholder="Search classes"
              className="w-full min-w-0 sm:w-64"
            />
          </div>
          {filteredRows.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-neutral-500">No matching classes.</p>
          ) : (
          <table className="w-full min-w-[36rem] text-left text-sm sm:min-w-[48rem] lg:min-w-[780px]">
            <thead className="border-b border-brand-100 text-[11px] font-semibold tracking-wider text-neutral-500 uppercase">
              <tr>
                <th className="px-4 py-2.5">Class</th>
                <th className="px-4 py-2.5">Section</th>
                <th className="px-4 py-2.5">Program</th>
                <th className="px-4 py-2.5">Pattern</th>
                <th className="px-4 py-2.5">Subjects</th>
                <th className="px-4 py-2.5">Students</th>
                <th className="px-4 py-2.5">Class teacher</th>
                <th className="px-4 py-2.5">Teachers</th>
                {canEdit ? <th className="px-4 py-2.5 text-right"> </th> : null}
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => {
                const studentsLink = schoolId
                  ? classStudentsHref(row.classLevel, row.section, row.kind)
                  : null;
                const enrolled = row.draft
                  ? 0
                  : rosterCountForClass(rosterCounts, row);
                const rosterLabel = rosterCountLabel(enrolled);
                return (
                  <tr
                    key={row.key}
                    className="border-b border-neutral-100 last:border-0 hover:bg-brand-50/40"
                  >
                    <td className="px-4 py-3 whitespace-nowrap font-semibold text-neutral-950">
                      Class {row.classLevel}
                    </td>
                    <td className="px-4 py-3 text-neutral-700">{row.section}</td>
                    <td className="px-4 py-3 text-neutral-700">
                      {programDisplayName(
                        { code: row.programId, name: row.programName },
                        schoolName,
                      ) || "—"}
                    </td>
                    <td className="px-4 py-3 text-neutral-700">{examPatternLabel(row.examPattern)}</td>
                    <td className="px-4 py-3 text-neutral-700">
                      {row.subjects.length > 0 ? (
                        <span className="break-words">
                          {row.subjects.map((subject) => subjectLabel(subject)).join(", ")}
                        </span>
                      ) : (
                        <span className="text-neutral-400">{EMPTY}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {studentsLink ? (
                        <Link
                          href={studentsLink}
                          className={linkBtn}
                          title="Open students — same list Results uses"
                        >
                          <GraduationCap className="size-3.5 shrink-0" strokeWidth={2} />
                          {rosterLabel}
                        </Link>
                      ) : (
                        <span className="text-neutral-400 tabular-nums">{rosterLabel}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {row.teacherId ? (
                        <Link href={`/admin/teachers/${row.teacherId}`} className={linkBtn}>
                          <UserRound className="size-3.5 shrink-0" strokeWidth={2} />
                          {capitalizeWords(row.teacherName ?? "Class teacher")}
                        </Link>
                      ) : (
                        <span className="text-neutral-400">{EMPTY}</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Link href={teachersHref} className={linkBtn}>
                        <UserRound className="size-3.5 shrink-0" strokeWidth={2} />
                        Teachers
                      </Link>
                    </td>
                    {canEdit ? (
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-0.5">
                          <button
                            type="button"
                            title="Edit class"
                            disabled={pending}
                            className="inline-flex size-8 items-center justify-center rounded-md text-neutral-500 hover:bg-brand-50 hover:text-brand-800 disabled:opacity-40"
                            onClick={() => openEdit(row)}
                          >
                            <Pencil className="size-3.5" />
                          </button>
                          {row.kind === "section" ? (
                            <button
                              type="button"
                              title="Delete section"
                              disabled={pending}
                              className="inline-flex size-8 items-center justify-center rounded-md text-neutral-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-40"
                              onClick={() => removeSection(row)}
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          ) : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
          )}
          {canEdit ? (
            <div className="flex justify-end border-t border-brand-100 px-3 py-2.5 sm:px-4">
              {addClassButton}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
});
