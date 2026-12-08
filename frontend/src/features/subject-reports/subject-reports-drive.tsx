"use client";

import { useEffect } from "react";
import { useSetDrivePathCrumbs } from "@/components/layout/drive-path-context";
import { DriveBrowser, type DriveCrumb, type DriveItem } from "@/features/documents/drive-browser";
import { programLabel, TYPE_LABELS } from "@/features/schools/constants";
import type { SchoolProgramOffering } from "@/types/program";
import type { ClassOrganization } from "@/types/section";
import type { SchoolOption } from "@/types/school";
import type { Student } from "@/types/student";
import type { SubjectReport } from "@/types/subject-report";
import { SubjectReportTable } from "./subject-report-table";

type SubjectReportsDriveProps = {
  basePath: string;
  rootLabel?: string;
  /** Admin only — school picker. */
  schools?: SchoolOption[];
  schoolId?: string;
  schoolName?: string;
  classLevel?: number;
  organization?: ClassOrganization | null;
  /** Used to count students in class folders when organization seats are empty. */
  students?: Student[];
  /** School/teacher offerings — fills program names on the class list. */
  programOfferings?: SchoolProgramOffering[];
  /**
   * Always show these class folders (school = all enrolled levels;
   * teacher = assigned levels only), even if org/students are empty.
   */
  ensureClassLevels?: number[];
  report?: SubjectReport | null;
  /** When false, folder links omit `school=` (school / teacher portals). */
  includeSchoolParam?: boolean;
};

type ClassFolder = {
  classLevel: number;
  programs: string[];
  studentCount: number;
};

function classFolders(
  organization: ClassOrganization | null | undefined,
  students: Student[],
  ensureClassLevels: number[] = [],
  programOfferings: SchoolProgramOffering[] = [],
): ClassFolder[] {
  const folders = new Map<number, ClassFolder>();
  const ensure = (classLevel: number) => {
    const existing = folders.get(classLevel);
    if (existing) return existing;
    const created: ClassFolder = { classLevel, programs: [], studentCount: 0 };
    folders.set(classLevel, created);
    return created;
  };
  const addProgram = (folder: ClassFolder, name: string) => {
    const label = programLabel(name, name).trim();
    if (!label) return;
    if (!folder.programs.includes(label)) folder.programs.push(label);
  };

  // Enrolled programs first — first page should show Class + program name.
  for (const offering of programOfferings) {
    const name = offering.programName || offering.programCode;
    const levels = new Set<number>();
    for (const row of offering.classes ?? []) {
      if (row.classLevel >= 1 && row.classLevel <= 12) levels.add(row.classLevel);
    }
    if (offering.classFrom >= 1 && offering.classTo >= offering.classFrom) {
      for (let level = offering.classFrom; level <= Math.min(12, offering.classTo); level += 1) {
        levels.add(level);
      }
    }
    for (const classLevel of levels) addProgram(ensure(classLevel), name);
  }

  for (const row of organization?.wholeClasses ?? []) {
    const folder = ensure(row.classLevel);
    addProgram(folder, row.programName);
  }
  for (const section of organization?.sections ?? []) {
    const folder = ensure(section.classLevel);
    addProgram(folder, section.programName);
  }
  for (const student of students) {
    const folder = ensure(student.classLevel);
    folder.studentCount += 1;
    addProgram(folder, student.programName);
  }
  // School: every enrolled class. Teacher: every assigned class.
  for (const classLevel of ensureClassLevels) {
    if (classLevel >= 1 && classLevel <= 12) ensure(classLevel);
  }

  return [...folders.values()].sort((a, b) => a.classLevel - b.classLevel);
}

export function SubjectReportsDrive({
  basePath,
  rootLabel = "Subject Reports",
  schools = [],
  schoolId,
  schoolName,
  classLevel,
  organization,
  students = [],
  programOfferings = [],
  ensureClassLevels = [],
  report,
  includeSchoolParam = true,
}: SubjectReportsDriveProps) {
  const setDrivePath = useSetDrivePathCrumbs();
  const school = schools.find((item) => item.id === schoolId);
  const label = schoolName ?? school?.name;

  const href = (next: { school?: string; classLevel?: number; subject?: string }) => {
    const params = new URLSearchParams();
    if (includeSchoolParam && next.school) params.set("school", next.school);
    if (next.classLevel != null) params.set("class", String(next.classLevel));
    if (next.subject && next.subject !== "ALL") params.set("subject", next.subject);
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  useEffect(() => {
    if (!setDrivePath) return;
    // Keep School → Class in the top nav on the report view (do not clear on unmount).
    const crumbs: DriveCrumb[] = [];
    if (includeSchoolParam && schoolId && label) {
      crumbs.push({ label, href: href({ school: schoolId }) });
    }
    if (classLevel != null) {
      crumbs.push({
        label: `Class ${classLevel}`,
        href: href({ school: schoolId, classLevel }),
      });
    }
    setDrivePath(crumbs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, label, classLevel, setDrivePath, basePath, includeSchoolParam]);

  if (classLevel != null) {
    return report ? <SubjectReportTable report={report} /> : null;
  }

  if (schoolId || schools.length === 0) {
    // School / teacher (or admin with school open): class folders with program names.
    const folders = classFolders(
      organization,
      students,
      ensureClassLevels,
      programOfferings,
    );
    const breadcrumbs: DriveCrumb[] = [{ label: rootLabel, href: basePath }];
    if (includeSchoolParam && schoolId && label) {
      breadcrumbs.push({ label, href: href({ school: schoolId }) });
    }

    const items: DriveItem[] = folders.map((folder) => {
      const programs = folder.programs.join(", ");
      const count =
        folder.studentCount > 0
          ? `${folder.studentCount} student${folder.studentCount === 1 ? "" : "s"}`
          : null;
      return {
        id: String(folder.classLevel),
        name: `Class ${folder.classLevel}`,
        kind: "folder" as const,
        href: href({ school: schoolId, classLevel: folder.classLevel }),
        // First page: class + program name(s); open folder for the report.
        detail: [programs || "Program", count].filter(Boolean).join(" · "),
      };
    });

    return (
      <DriveBrowser
        breadcrumbs={breadcrumbs}
        items={items}
        emptyText={
          ensureClassLevels.length === 0 && folders.length === 0
            ? "No classes available"
            : "No classes set up yet"
        }
        searchPlaceholder="Search classes"
      />
    );
  }

  const items: DriveItem[] = [...schools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((item) => ({
      id: item.id,
      name: item.name,
      kind: "folder" as const,
      href: href({ school: item.id }),
      detail: TYPE_LABELS[item.type],
      imageSrc: item.hasLogo ? `/admin/schools/${item.id}/logo` : undefined,
      nameLogo: true,
    }));

  return (
    <DriveBrowser
      breadcrumbs={[{ label: rootLabel, href: basePath }]}
      items={items}
      emptyText="No schools yet"
      searchPlaceholder="Search schools"
    />
  );
}
