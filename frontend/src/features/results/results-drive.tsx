"use client";

import { wasEdited } from "@/features/documents/constants";
import { DriveBrowser, type DriveCrumb, type DriveItem } from "@/features/documents/drive-browser";
import { programLabel, TYPE_LABELS } from "@/features/schools/constants";
import type { SchoolClassTestSlot } from "@/types/answer-key";
import type { DeleteResult } from "@/types/document";
import type { LearningProgram } from "@/types/program";
import type { ResultSet } from "@/types/result";
import { formatDateTime, formatNumber } from "@/utils/format";
import { RESULTS_PATH, resultEnterHref, resultSetHref } from "./constants";
import { DRIVE_TESTS, type DrivePath, type DriveSchool } from "./drive-path";
import { isRegularProgramCode, resultOfferingsForSchool } from "./school-program";

export type { DrivePath, DriveSchool } from "./drive-path";

type ResultsDriveProps = {
  resultSets: ResultSet[];
  programs: LearningProgram[];
  schools: DriveSchool[];
  path: DrivePath;
  /** Class slots from answer keys — program/section rows when Test IDs differ. */
  classSlots?: SchoolClassTestSlot[];
  publishAction: (id: string, classLevel: number, published: boolean) => Promise<DeleteResult>;
  deleteAction: (id: string, classLevel: number) => Promise<DeleteResult>;
};

type ClassDriveRow = {
  key: string;
  classLevel: number;
  program?: string;
  programTitle: string;
  label: string;
};

function hrefFor(path: DrivePath, schoolType?: DriveSchool["type"]) {
  const params = new URLSearchParams();
  if (schoolType) params.set("type", schoolType);
  if (path.schoolId) params.set("school", path.schoolId);
  if (path.testNumber) params.set("test", String(path.testNumber));
  if (path.program) params.set("program", path.program);
  const q = params.toString();
  return q ? `${RESULTS_PATH}?${q}` : RESULTS_PATH;
}

function findResultSet(resultSets: ResultSet[], path: DrivePath) {
  if (!path.schoolId || path.testNumber === undefined) return undefined;
  const matches = resultSets.filter(
    (item) => item.school.id === path.schoolId && item.testNumber === path.testNumber,
  );
  if (path.program) {
    return matches.find((item) => item.program === path.program) ?? matches[0];
  }
  return matches[0];
}

function titleForProgram(
  code: string | undefined,
  programs: LearningProgram[],
  school: DriveSchool | undefined,
  fallbackName?: string | null,
) {
  if (!code) return "Program";
  return (
    programLabel(
      code,
      fallbackName ?? school?.programLabels?.[code] ?? programs.find((row) => row.code === code)?.name,
    ) || code
  );
}

/**
 * One drive row per class the school offers. Opening the class shows every
 * section (even when sections use different programs). Do not split the list
 * by program or section.
 */
function classDriveRows(
  school: DriveSchool | undefined,
  resultSets: ResultSet[],
  programs: LearningProgram[],
  testNumber: number,
  _classSlots: SchoolClassTestSlot[],
): ClassDriveRow[] {
  const offerings = resultOfferingsForSchool(school, programs);
  if (!offerings.length) return [];

  const enrolledCodes = new Set(offerings.map((row) => row.code));
  const schoolSets = resultSets.filter(
    (item) =>
      item.school.id === school?.id &&
      item.testNumber === testNumber &&
      item.program != null &&
      enrolledCodes.has(item.program) &&
      !(school?.type === "CUSTOMIZED" && isRegularProgramCode(item.program, programs)),
  );

  const classLevels = [
    ...new Set(offerings.flatMap((offering) => offering.classLevels)),
  ]
    .filter((level) => level >= 1 && level <= 12)
    .sort((a, b) => a - b);

  return classLevels.map((classLevel) => {
    const atClass = offerings.filter((row) => row.classLevels.includes(classLevel));
    const withSheet = schoolSets.filter((set) =>
      set.classes.some((row) => row.classLevel === classLevel),
    );
    // Prefer a program that already has a sheet for enter/publish helpers.
    const program =
      withSheet[0]?.program ??
      atClass[0]?.code ??
      undefined;
    const programTitle = titleForProgram(
      program,
      programs,
      school,
      withSheet[0]?.programName ?? atClass[0]?.name,
    );
    return {
      key: String(classLevel),
      classLevel,
      program,
      programTitle,
      label: `Class ${classLevel}`,
    };
  });
}

export function ResultsDrive({
  resultSets,
  programs,
  schools,
  path,
  classSlots = [],
  publishAction,
  deleteAction,
}: ResultsDriveProps) {
  const schoolId = path.schoolId;
  const currentSchool = schools.find((school) => school.id === schoolId);
  const link = (next: DrivePath, type?: DriveSchool["type"]) =>
    hrefFor(next, type ?? currentSchool?.type ?? schools.find((s) => s.id === next.schoolId)?.type);

  // Root "Results" is omitted — top navbar already has Results and Ranks.
  const breadcrumbs: DriveCrumb[] = [{ label: "Results and Ranks", href: RESULTS_PATH }];
  if (schoolId) {
    breadcrumbs.push({
      label: currentSchool?.name ?? "School",
      href: link({ schoolId }),
    });
  }
  if (schoolId && path.testNumber !== undefined) {
    breadcrumbs.push({
      label: `Test ${path.testNumber}`,
      href: link({ schoolId, testNumber: path.testNumber }),
    });
  }

  const atRoot = !schoolId;
  const inSchool = Boolean(schoolId);
  const inTest = inSchool && path.testNumber !== undefined;

  const driveItems: DriveItem[] = [];

  if (atRoot) {
    driveItems.push(
      ...[...schools]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((school) => ({
          id: school.id,
          name: school.name,
          kind: "folder" as const,
          href: link({ schoolId: school.id }, school.type),
          detail: TYPE_LABELS[school.type],
        })),
    );
  } else if (inSchool && !inTest) {
    driveItems.push(
      ...DRIVE_TESTS.map((testNumber) => {
        const sets = resultSets.filter(
          (item) => item.school.id === schoolId && item.testNumber === testNumber,
        );
        const count = sets.reduce((total, item) => total + item.classes.length, 0);
        return {
          id: String(testNumber),
          name: `Test ${testNumber}`,
          kind: "folder" as const,
          href: link({ schoolId, testNumber }),
          detail: count > 0 ? `${count} uploaded` : "Empty",
        };
      }),
    );
  } else if (inTest && schoolId && path.testNumber !== undefined) {
    const testNumber = path.testNumber;
    const offerings = resultOfferingsForSchool(currentSchool, programs);
    const enrolledCodes = new Set(offerings.map((row) => row.code));
    const classRows = classDriveRows(
      currentSchool,
      resultSets,
      programs,
      testNumber,
      classSlots,
    ).map((row): DriveItem => {
      // No program in the URL — enter board loads every section for this class.
      const enterHref = resultEnterHref({
        schoolId,
        testNumber,
        classLevel: row.classLevel,
      });
      const setsAtClass = resultSets.filter(
        (item) =>
          item.school.id === schoolId &&
          item.testNumber === testNumber &&
          item.classes.some((sheet) => sheet.classLevel === row.classLevel) &&
          item.program != null &&
          enrolledCodes.has(item.program),
      );
      const sheets = setsAtClass
        .map((set) => ({
          set,
          sheet: set.classes.find((item) => item.classLevel === row.classLevel)!,
        }))
        .filter((item) => item.sheet);

      if (sheets.length === 0) {
        return {
          id: `empty:${row.key}`,
          name: row.label,
          kind: "folder",
          href: enterHref,
          detail: "Empty",
        };
      }

      const primary = sheets[0]!;
      const viewHref = resultSetHref(RESULTS_PATH, primary.set.id, row.classLevel);
      const rowCount = sheets.reduce((sum, item) => sum + item.sheet.rowCount, 0);
      const classPublished = sheets.every((item) => item.sheet.published);
      const latest = sheets.reduce((a, b) =>
        a.sheet.updatedAt >= b.sheet.updatedAt ? a : b,
      );
      return {
        id: `class:${row.classLevel}`,
        name: row.label,
        kind: "file",
        fileKind: "sheet",
        href: enterHref,
        detail: classPublished
          ? `${formatNumber(rowCount)} students · Published`
          : `${formatNumber(rowCount)} students · Hidden`,
        modified: wasEdited({
          createdAt: primary.set.createdAt,
          updatedAt: latest.sheet.updatedAt,
        })
          ? formatDateTime(latest.sheet.updatedAt)
          : undefined,
        published: classPublished,
        publishLabel: row.label,
        onPublish: async (published) => {
          let last: DeleteResult = { ok: true };
          for (const item of sheets) {
            last = await publishAction(item.set.id, row.classLevel, published);
            if (!last.ok) return last;
          }
          return last;
        },
        onDelete: async () => {
          let last: DeleteResult = { ok: true };
          for (const item of sheets) {
            last = await deleteAction(item.set.id, row.classLevel);
            if (!last.ok) return last;
          }
          return last;
        },
        deleteNoun: "class result",
        actions: [
          { label: "Enter marks", href: enterHref, icon: "edit" },
          { label: "View", href: viewHref, icon: "view" },
        ],
      };
    });
    driveItems.push(...classRows);
  }

  const emptyText = atRoot
    ? "No schools yet"
    : inTest
      ? "No classes for this school"
      : "No tests yet";

  return (
    <DriveBrowser
      breadcrumbs={breadcrumbs}
      items={driveItems}
      emptyText={emptyText}
      searchPlaceholder={
        atRoot ? "Search schools" : inTest ? "Search classes" : "Search tests"
      }
    />
  );
}
