"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { wasEdited } from "@/features/documents/constants";
import { DriveBrowser, type DriveCrumb, type DriveItem } from "@/features/documents/drive-browser";
import type { ResultSet } from "@/types/result";
import { formatDateTime, formatNumber } from "@/utils/format";
import {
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

type ClassBucket = {
  classLevel: number;
  label: string;
  sets: ResultSet[];
  rowCount: number;
  published: boolean;
  updatedAt: string;
  primary: ResultSet;
};

/** One Class N bucket — every program/section sheet for that class. */
function classBuckets(openSets: ResultSet[]): ClassBucket[] {
  const byLevel = new Map<number, ResultSet[]>();
  for (const set of openSets) {
    for (const sheet of set.classes) {
      const list = byLevel.get(sheet.classLevel) ?? [];
      list.push(set);
      byLevel.set(sheet.classLevel, list);
    }
  }

  return [...byLevel.entries()]
    .sort(([a], [b]) => a - b)
    .map(([classLevel, sets]) => {
      const unique = [...new Map(sets.map((set) => [set.id, set])).values()];
      const sheets = unique
        .map((set) => set.classes.find((row) => row.classLevel === classLevel)!)
        .filter(Boolean);
      // Prefer a teacher section label (Class 8-B) when every sheet shares one.
      const labels = [
        ...new Set(
          sheets
            .map((sheet) => sheet.label?.trim())
            .filter((label): label is string => Boolean(label)),
        ),
      ];
      const sectionOnly =
        labels.length === 1 &&
        /class\s*\d+/i.test(labels[0]!) &&
        /[-–]\s*[A-Z0-9]/i.test(labels[0]!);
      const label = sectionOnly ? labels[0]! : `Class ${classLevel}`;
      const rowCount = sheets.reduce((sum, sheet) => sum + sheet.rowCount, 0);
      const classPublished =
        unique.every((set) => set.published) && sheets.every((sheet) => sheet.published);
      const latest = sheets.reduce((a, b) => (a.updatedAt >= b.updatedAt ? a : b));
      const primary = unique.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!;
      return {
        classLevel,
        label,
        sets: unique,
        rowCount,
        published: classPublished,
        updatedAt: latest.updatedAt,
        primary,
      };
    });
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

  const sheetItem = (bucket: ClassBucket): DriveItem => {
    const { primary, classLevel, label, rowCount, published, updatedAt } = bucket;
    const testFolder = resultsTestFolderHref(basePath, primary.testNumber);
    const view = resultSetHref(basePath, primary.id, classLevel, school || undefined, testFolder);
    return {
      id: `class:${classLevel}`,
      name: label,
      kind: "file",
      fileKind: "sheet",
      href: published ? view : undefined,
      blockedMessage: published
        ? undefined
        : "Not Published. This result will open here once the admin publishes it.",
      detail: published
        ? studentCount(rowCount)
        : `${studentCount(rowCount)} · Not Published`,
      modified: published
        ? `${wasEdited({ createdAt: primary.createdAt, updatedAt }) ? "Updated" : "Published"} ${formatDateTime(updatedAt)}`
        : `Not Published · ${formatDateTime(updatedAt)}`,
      actions: published
        ? [
            { label: "View results & ranks", href: view, icon: "view" },
            {
              label: "Download sheet",
              href: resultSheetDownloadHref(basePath, primary.id, classLevel),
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
      const buckets = classBuckets(sets);
      const students = buckets.reduce((total, bucket) => total + bucket.rowCount, 0);
      const anyLive = buckets.some((bucket) => bucket.published);
      const sheetCount = buckets.length;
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
    // Step 2 — one Class N row (all programs / sections for that class).
    items = classBuckets(openSets).map(sheetItem);
    emptyText = "No classes in this test yet.";
  }

  const searchItems = testNumbers.flatMap((testNumber) => {
    const sets = resultSets.filter((set) => set.testNumber === testNumber);
    return classBuckets(sets).map((bucket) => ({
      ...sheetItem(bucket),
      id: `search:${testNumber}:${bucket.classLevel}`,
      name: `Test ${testNumber} · ${bucket.label}`,
    }));
  });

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
