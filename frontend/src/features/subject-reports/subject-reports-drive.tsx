"use client";

import { useEffect } from "react";
import { useSetDrivePathCrumbs } from "@/components/layout/drive-path-context";
import { DriveBrowser, type DriveCrumb, type DriveItem } from "@/features/documents/drive-browser";
import { programLabel, TYPE_LABELS } from "@/features/schools/constants";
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
  report?: SubjectReport | null;
};

type ClassFolder = {
  classLevel: number;
  programs: string[];
  studentCount: number;
};

function classFolders(
  organization: ClassOrganization | null | undefined,
  students: Student[],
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
    if (!folder.programs.includes(name)) folder.programs.push(name);
  };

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
  report,
}: SubjectReportsDriveProps) {
  const setDrivePath = useSetDrivePathCrumbs();
  const school = schools.find((item) => item.id === schoolId);
  const label = schoolName ?? school?.name;

  const href = (next: { school?: string; classLevel?: number }) => {
    const params = new URLSearchParams();
    if (next.school) params.set("school", next.school);
    if (next.classLevel != null) params.set("class", String(next.classLevel));
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  useEffect(() => {
    if (!setDrivePath) return;
    const crumbs: DriveCrumb[] = [];
    if (schoolId && label) crumbs.push({ label, href: href({ school: schoolId }) });
    if (schoolId && label && classLevel != null) {
      crumbs.push({
        label: `Class ${classLevel}`,
        href: href({ school: schoolId, classLevel }),
      });
    } else if (!schoolId && classLevel != null) {
      crumbs.push({ label: `Class ${classLevel}`, href: href({ classLevel }) });
    }
    setDrivePath(crumbs);
    return () => setDrivePath([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, label, classLevel, setDrivePath, basePath]);

  if (classLevel != null) {
    return report ? <SubjectReportTable report={report} /> : null;
  }

  if (schoolId || schools.length === 0) {
    // School / teacher (or admin with school open): class folders.
    const folders = classFolders(organization, students);
    const breadcrumbs: DriveCrumb[] = [{ label: rootLabel, href: basePath }];
    if (schoolId && label) breadcrumbs.push({ label, href: href({ school: schoolId }) });

    const items: DriveItem[] = folders.map((folder) => {
      const programs = folder.programs.map((name) => programLabel(name, name)).join(", ");
      const count =
        folder.studentCount > 0
          ? `${folder.studentCount} student${folder.studentCount === 1 ? "" : "s"}`
          : "Empty";
      return {
        id: String(folder.classLevel),
        name: `Class ${folder.classLevel}`,
        kind: "folder" as const,
        href: href({ school: schoolId, classLevel: folder.classLevel }),
        detail: [programs, count].filter(Boolean).join(" · "),
      };
    });

    return (
      <DriveBrowser
        breadcrumbs={breadcrumbs}
        items={items}
        emptyText="No classes set up yet"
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
