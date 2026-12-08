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
 * One drive row per class. When the same class has sheets in more than one
 * program, show Class N · Program (never split into Section A / Section B rows).
 */
function classDriveRows(
  school: DriveSchool | undefined,
  resultSets: ResultSet[],
  programs: LearningProgram[],
  testNumber: number,
  classSlots: SchoolClassTestSlot[],
): ClassDriveRow[] {
  const schoolSets = resultSets.filter(
    (item) => item.school.id === school?.id && item.testNumber === testNumber,
  );
  const offerings = resultOfferingsForSchool(school, programs);

  const classLevels = [
    ...new Set([
      ...classSlots.filter((slot) => slot.testNumber === testNumber).map((slot) => slot.classLevel),
      ...schoolSets.flatMap((set) => set.classes.map((row) => row.classLevel)),
      ...offerings.flatMap((offering) => offering.classLevels),
    ]),
  ]
    .filter((level) => level >= 1 && level <= 12)
    .sort((a, b) => a - b);

  const rows: ClassDriveRow[] = [];

  for (const classLevel of classLevels) {
    const slot = classSlots.find(
      (item) => item.testNumber === testNumber && item.classLevel === classLevel,
    );

    // Programs with a sheet and/or enrolled at this class (ignore section rows).
    const programsAt = new Map<string, string>();
    for (const set of schoolSets) {
      if (!set.classes.some((row) => row.classLevel === classLevel)) continue;
      if (school?.type === "CUSTOMIZED" && isRegularProgramCode(set.program ?? undefined, programs)) {
        continue;
      }
      const code = set.program ?? undefined;
      if (!code) continue;
      programsAt.set(code, titleForProgram(code, programs, school, set.programName));
    }
    for (const offering of offerings) {
      if (!offering.classLevels.includes(classLevel)) continue;
      if (school?.type === "CUSTOMIZED" && isRegularProgramCode(offering.code, programs)) continue;
      if (!programsAt.has(offering.code)) {
        programsAt.set(offering.code, titleForProgram(offering.code, programs, school, offering.name));
      }
    }
    // Slot may list several section programs — collect distinct programs only.
    if (slot) {
      const codes = [
        slot.programCode,
        ...slot.rows.map((row) => row.programCode),
      ].filter((code): code is string => Boolean(code));
      for (const code of codes) {
        if (school?.type === "CUSTOMIZED" && isRegularProgramCode(code, programs)) continue;
        if (!programsAt.has(code)) {
          programsAt.set(code, titleForProgram(code, programs, school));
        }
      }
    }

    if (programsAt.size > 1) {
      for (const [code, programTitle] of programsAt) {
        rows.push({
          key: `${classLevel}:${code}`,
          classLevel,
          program: code,
          programTitle,
          label: `Class ${classLevel} · ${programTitle}`,
        });
      }
      continue;
    }

    const only = [...programsAt.entries()][0];
    const program = only?.[0] ?? slot?.programCode ?? undefined;
    const programTitle = only?.[1] ?? titleForProgram(program, programs, school);
    rows.push({
      key: String(classLevel),
      classLevel,
      program,
      programTitle,
      label: `Class ${classLevel}`,
    });
  }

  return rows.sort(
    (a, b) =>
      a.classLevel - b.classLevel ||
      a.label.localeCompare(b.label, undefined, { numeric: true }),
  );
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
    const classRows = classDriveRows(
      currentSchool,
      resultSets,
      programs,
      testNumber,
      classSlots,
    ).map((row): DriveItem => {
      const entryPath: DrivePath = {
        schoolId,
        testNumber,
        classLevel: row.classLevel,
        program: row.program,
      };
      const resultSet = findResultSet(resultSets, entryPath);
      const sheet = resultSet?.classes.find((item) => item.classLevel === row.classLevel);
      const enterHref = resultEnterHref({
        schoolId,
        program: row.program,
        testNumber,
        classLevel: row.classLevel,
      });

      if (!sheet || !resultSet) {
        return {
          id: `empty:${row.key}`,
          name: row.label,
          kind: "folder",
          href: enterHref,
          detail: "Empty",
        };
      }

      const viewHref = resultSetHref(RESULTS_PATH, resultSet.id, row.classLevel);
      const classPublished = sheet.published;
      return {
        id: `${resultSet.id}:${row.key}`,
        name: row.label,
        kind: "file",
        fileKind: "sheet",
        href: enterHref,
        detail: classPublished
          ? `${formatNumber(sheet.rowCount)} students · Published`
          : `${formatNumber(sheet.rowCount)} students · Hidden`,
        modified: wasEdited({ createdAt: resultSet.createdAt, updatedAt: sheet.updatedAt })
          ? formatDateTime(sheet.updatedAt)
          : undefined,
        published: classPublished,
        publishLabel: row.label,
        onPublish: publishAction.bind(null, resultSet.id, row.classLevel),
        onDelete: () => deleteAction(resultSet.id, row.classLevel),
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
