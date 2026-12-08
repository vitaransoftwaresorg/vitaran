"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { wasEdited } from "@/features/documents/constants";
import { DriveBrowser, type DriveCrumb, type DriveItem } from "@/features/documents/drive-browser";
import type { ResultSet } from "@/types/result";
import { formatDateTime, formatNumber } from "@/utils/format";
import {
  resultProgramLabel,
  resultSetHref,
  resultSheetDownloadHref,
  studentCount,
} from "./constants";
import { resultsTestFolderHref, writeResultsFolderTrail } from "./portal-drive-path";

type PortalResultsDriveProps = {
  resultSets: ResultSet[];
  basePath: string;
  /** Keep this School ID in drive links (public results lookup). */
  schoolCode?: string;
};

/** Label Class N, or Class N · Program when several programs share that class. */
function classSheetName(set: ResultSet, classLevel: number, openSets: ResultSet[]) {
  const sheet = set.classes.find((row) => row.classLevel === classLevel);
  const base = sheet?.label?.trim() || `Class ${classLevel}`;
  // Teacher-scoped labels already include the section (e.g. Class 8-B).
  if (sheet?.label && /class\s*\d+/i.test(sheet.label) && /[-–]\s*[A-Z0-9]/i.test(sheet.label)) {
    return sheet.label.trim();
  }
  const programsAtClass = new Set(
    openSets
      .filter((item) => item.classes.some((row) => row.classLevel === classLevel))
      .map((item) => item.program ?? item.programName ?? item.id),
  );
  if (programsAtClass.size <= 1) return base;
  const program = resultProgramLabel(set);
  return program ? `Class ${classLevel} · ${program}` : base;
}

/** School / teacher results: select a test, then open a class. No program step. */
export function PortalResultsDrive({ resultSets, basePath, schoolCode }: PortalResultsDriveProps) {
  const params = useSearchParams();
  const school = schoolCode?.trim() || params.get("school")?.trim() || "";

  const testNumbers = [
    ...new Set(resultSets.map((set) => set.testNumber).filter((n) => Number.isInteger(n) && n > 0)),
  ].sort((a, b) => b - a);

  const testParam = params.get("test");
  const testAsNumber = Number(testParam);
  // Prefer test number (?test=3). Fall back to a result-set id from older links.
  const openTestNumber =
    Number.isInteger(testAsNumber) && testAsNumber > 0 && testNumbers.includes(testAsNumber)
      ? testAsNumber
      : resultSets.find((set) => set.id === testParam)?.testNumber;

  const openSets =
    openTestNumber != null
      ? resultSets
          .filter((set) => set.testNumber === openTestNumber)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      : [];

  const href = (next: { test?: number } = {}) => {
    if (next.test != null && !school) return resultsTestFolderHref(basePath, next.test);
    const query = new URLSearchParams();
    if (school) query.set("school", school);
    if (next.test != null) query.set("test", String(next.test));
    return query.size ? `${basePath}?${query}` : basePath;
  };

  const sheetItem = (set: ResultSet, classLevel: number, name: string): DriveItem => {
    const sheet = set.classes.find((row) => row.classLevel === classLevel)!;
    const testFolder = resultsTestFolderHref(basePath, set.testNumber);
    const view = resultSetHref(basePath, set.id, classLevel, school || undefined, testFolder);
    const live = sheet.published && set.published;
    return {
      id: `${set.id}:${classLevel}`,
      name,
      kind: "file",
      fileKind: "sheet",
      href: live ? view : undefined,
      blockedMessage: live
        ? undefined
        : "Not Published. This result will open here once the admin publishes it.",
      detail: live
        ? studentCount(sheet.rowCount)
        : `${studentCount(sheet.rowCount)} · Not Published`,
      modified: live
        ? `${wasEdited({ createdAt: set.createdAt, updatedAt: sheet.updatedAt }) ? "Updated" : "Published"} ${formatDateTime(sheet.updatedAt)}`
        : `Not Published · ${formatDateTime(sheet.updatedAt)}`,
      actions: live
        ? [
            { label: "View results & ranks", href: view, icon: "view" },
            {
              label: "Download sheet",
              href: resultSheetDownloadHref(basePath, set.id, classLevel),
              icon: "download",
              download: true,
            },
          ]
        : [],
    };
  };

  const breadcrumbs: DriveCrumb[] = [{ label: "Results and Ranks", href: basePath }];
  if (openTestNumber != null) {
    breadcrumbs.push({
      label: `Test ${openTestNumber}`,
      href: href({ test: openTestNumber }),
    });
  }

  // Remember Test folder so opening a class sheet can Back to the class list.
  const folderTrail = breadcrumbs.slice(1);
  const folderTrailKey = folderTrail.map((crumb) => `${crumb.href}\0${crumb.label}`).join("\n");
  useEffect(() => {
    writeResultsFolderTrail(
      openTestNumber != null ? href({ test: openTestNumber }) : basePath,
      folderTrail,
    );
    // folderTrailKey tracks content; href() is stable for the open test.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basePath, openTestNumber, folderTrailKey]);

  let items: DriveItem[];
  let emptyText = "Test results for your school will appear here when they are available.";

  if (openTestNumber == null) {
    // Step 1 — pick a test
    items = testNumbers.map((testNumber) => {
      const sets = resultSets.filter((set) => set.testNumber === testNumber);
      // Count each program×class sheet (same class in two programs = two sheets).
      const sheetCount = sets.reduce((total, set) => total + set.classes.length, 0);
      const students = sets.reduce(
        (total, set) => total + set.classes.reduce((sum, row) => sum + row.rowCount, 0),
        0,
      );
      const anyLive = sets.some((set) => set.published && set.classes.some((row) => row.published));
      return {
        id: `test:${testNumber}`,
        name: `Test ${testNumber}`,
        kind: "folder" as const,
        href: href({ test: testNumber }),
        detail: anyLive
          ? `${sheetCount} ${sheetCount === 1 ? "class" : "classes"} · ${formatNumber(students)} students`
          : `${sheetCount} ${sheetCount === 1 ? "class" : "classes"} · Not Published`,
        modified: anyLive
          ? formatDateTime(sets[0]!.updatedAt)
          : `Not Published · ${formatDateTime(sets[0]!.updatedAt)}`,
      };
    });
  } else {
    // Step 2 — one row per result set × class (different programs keep separate sheets).
    items = openSets
      .flatMap((set) =>
        set.classes.map((sheet) =>
          sheetItem(set, sheet.classLevel, classSheetName(set, sheet.classLevel, openSets)),
        ),
      )
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    emptyText = "No classes in this test yet.";
  }

  const searchItems = resultSets.flatMap((set) =>
    set.classes.map((row) =>
      sheetItem(set, row.classLevel, `Test ${set.testNumber} · ${row.label || `Class ${row.classLevel}`}`),
    ),
  );

  return (
    <DriveBrowser
      breadcrumbs={breadcrumbs}
      items={items}
      searchItems={searchItems}
      emptyText={emptyText}
      searchPlaceholder={openTestNumber == null ? "Search tests" : "Search classes"}
    />
  );
}
