"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useSetDrivePathCrumbs } from "@/components/layout/drive-path-context";
import { DriveBrowser, type DriveCrumb, type DriveItem } from "@/features/documents/drive-browser";
import { documentAnswersHref } from "@/features/documents/constants";
import { displaySectionName } from "@/features/schools/section-label";
import { programLabel } from "@/features/schools/constants";
import type { AnswerKey } from "@/types/answer-key";
import type { ClassOrganization } from "@/types/section";
import type { SchoolOption } from "@/types/school";
import { rememberAdminNavLabel } from "@/features/admin/nav-labels";
import {
  createSchoolSectionKeyAction,
  ensureSchoolSectionKeyAction,
  setAnswerKeyPublishedAction,
} from "./actions";
import { SCHOOL_KEYS_PATH } from "./constants";
import { DRIVE_TESTS, writeSchoolKeysFolderTrail } from "./drive-path";
import { answerKeyPublishMessages } from "./publish-copy";

export type SchoolKeyBoardItem = {
  platform: AnswerKey;
  schoolKey: AnswerKey | null;
};

export type SchoolKeyBoard = {
  school: { id: string; name: string; code: string };
  sectionId: string | null;
  sectionName: string | null;
  classLevel: number;
  programCode: string;
  items: SchoolKeyBoardItem[];
};

type SchoolKeysDriveProps = {
  schools: SchoolOption[];
  schoolId?: string;
  programCode?: string;
  testNumber?: number;
  organization?: ClassOrganization | null;
  /** Boards keyed by section id, or `class:{level}` for whole-class. */
  boardsByScope?: Record<string, SchoolKeyBoard>;
  counts?: {
    schools: Record<string, number>;
    programs: Record<string, { keyCount: number; tests: Record<string, number> }>;
  };
};

function schoolKeyCountLabel(count: number) {
  if (count <= 0) return null;
  return count === 1 ? "1 school key" : `${count} school keys`;
}

function schoolHref(schoolId: string) {
  return `${SCHOOL_KEYS_PATH}?${new URLSearchParams({ school: schoolId })}`;
}

function programHref(schoolId: string, program: string) {
  return `${SCHOOL_KEYS_PATH}?${new URLSearchParams({
    school: schoolId,
    program,
  })}`;
}

function testHref(schoolId: string, program: string, testNumber: number) {
  return `${SCHOOL_KEYS_PATH}?${new URLSearchParams({
    school: schoolId,
    program,
    test: String(testNumber),
  })}`;
}

function schoolType(schools: SchoolOption[], schoolId?: string) {
  return schools.find((item) => item.id === schoolId)?.type;
}

function offeringLabel(
  school: SchoolOption,
  code: string,
  organization?: ClassOrganization | null,
) {
  const normalized = code.trim().toUpperCase();
  const fromClass =
    organization?.sections.find((row) => row.programCode.trim().toUpperCase() === normalized)
      ?.programName ||
    organization?.wholeClasses.find((row) => row.programCode.trim().toUpperCase() === normalized)
      ?.programName;
  return (
    school.programLabels[code] ||
    school.programLabels[normalized] ||
    school.offerings.find((item) => item.code === code || item.code === normalized)?.name ||
    fromClass ||
    programLabel(code)
  );
}

/** Programs this school actually runs on its classes and sections. */
export function programsFromOrganization(
  school: SchoolOption,
  organization?: ClassOrganization | null,
) {
  const byCode = new Map<string, { code: string; name: string; classLevels: Set<number> }>();
  const add = (code: string | null | undefined, name: string | null | undefined, classLevel: number) => {
    const normalized = (code || "").trim().toUpperCase();
    if (!normalized) return;
    const current = byCode.get(normalized) ?? {
      code: normalized,
      name: name?.trim() || offeringLabel(school, normalized, organization),
      classLevels: new Set<number>(),
    };
    if (name?.trim()) current.name = name.trim();
    current.classLevels.add(classLevel);
    byCode.set(normalized, current);
  };

  for (const section of organization?.sections ?? []) {
    add(section.programCode, section.programName, section.classLevel);
  }
  for (const row of organization?.wholeClasses ?? []) {
    add(row.programCode, row.programName, row.classLevel);
  }

  if (byCode.size === 0) {
    const fallback =
      school.offerings.length > 0
        ? school.offerings.map((item) => ({
            code: item.code,
            name: item.name || offeringLabel(school, item.code, organization),
            classLevels: item.classLevels,
          }))
        : school.programs.map((code) => ({
            code,
            name: offeringLabel(school, code, organization),
            classLevels: [] as number[],
          }));
    return fallback.map((item) => ({
      code: item.code,
      name: item.name,
      detail: item.classLevels.length ? `Classes ${item.classLevels.join(", ")}` : "Programs",
    }));
  }

  return [...byCode.values()].map((item) => {
    const classLevels = [...item.classLevels].sort((a, b) => a - b);
    return {
      code: item.code,
      name: item.name,
      detail: classLevels.length ? `Classes ${classLevels.join(", ")}` : "Programs",
    };
  });
}

export function SchoolKeysDrive({
  schools,
  schoolId,
  programCode,
  testNumber,
  organization,
  boardsByScope = {},
  counts = { schools: {}, programs: {} },
}: SchoolKeysDriveProps) {
  const customized = schoolType(schools, schoolId) === "CUSTOMIZED";
  const baseKeyName = customized ? "customized key" : "our key";
  const router = useRouter();
  const setCrumbs = useSetDrivePathCrumbs();
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [, startCreating] = useTransition();

  const school = schools.find((item) => item.id === schoolId);

  const folderCrumbs: DriveCrumb[] = [];
  if (schoolId && school) {
    folderCrumbs.push({ label: school.name, href: schoolHref(school.id) });
  }
  if (schoolId && school && programCode) {
    folderCrumbs.push({
      label: offeringLabel(school, programCode, organization),
      href: programHref(school.id, programCode),
    });
  }
  if (schoolId && school && programCode && testNumber != null) {
    folderCrumbs.push({
      label: `Test ${testNumber}`,
      href: testHref(school.id, programCode, testNumber),
    });
  }

  useEffect(() => {
    if (school) rememberAdminNavLabel("school", school.id, school.name);
    const href = `${window.location.pathname}${window.location.search}`;
    writeSchoolKeysFolderTrail(href, folderCrumbs);
    // Push into the top navbar immediately — don't wait only on DriveBrowser.
    setCrumbs?.(folderCrumbs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, school?.id, school?.name, programCode, testNumber, setCrumbs]);

  const openSchoolKey = (
    platformKeyId: string,
    targetSectionId: string | null,
    createKey: string,
    from: string,
  ) => {
    if (!schoolId) return;
    setCreatingId(createKey);
    startCreating(async () => {
      const result = await ensureSchoolSectionKeyAction({
        platformKeyId,
        schoolId,
        sectionId: targetSectionId,
        programCode,
      });
      setCreatingId(null);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      router.push(documentAnswersHref(SCHOOL_KEYS_PATH, result.id, from));
    });
  };

  /** Create a school key with no platform/customized key to copy from yet. */
  const createSchoolKeyDirect = (
    schoolProgramCode: string,
    classLevel: number,
    testKeyNumber: number,
    createKey: string,
    from: string,
  ) => {
    if (!schoolId) return;
    setCreatingId(createKey);
    startCreating(async () => {
      const result = await createSchoolSectionKeyAction({
        schoolId,
        programCode: schoolProgramCode,
        classLevel,
        testNumber: testKeyNumber,
      });
      setCreatingId(null);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      router.push(documentAnswersHref(SCHOOL_KEYS_PATH, result.id, from));
    });
  };

  // School → pick program. Use class/section programs so a section program
  // still shows when the enrollment list is behind the school profile.
  if (schoolId && school && !programCode) {
    const programs = programsFromOrganization(school, organization);

    return (
      <DriveBrowser
        key={`school-keys:${school.id}`}
        breadcrumbs={[{ label: "School Keys", href: SCHOOL_KEYS_PATH }, ...folderCrumbs]}
        items={programs
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((item) => ({
            id: item.code,
            name: item.name,
            kind: "folder" as const,
            href: programHref(school.id, item.code),
            detail:
              schoolKeyCountLabel(
                counts.programs[item.code]?.keyCount ??
                  counts.programs[item.code.toUpperCase()]?.keyCount ??
                  0,
              ) ?? item.detail,
          }))}
        emptyText="No programs enrolled for this school."
        searchPlaceholder="Search programs"
      />
    );
  }

  // School → program → pick test (before class)
  if (schoolId && school && programCode && testNumber === undefined) {
    return (
      <DriveBrowser
        key={`school-keys:${school.id}:program:${programCode}`}
        breadcrumbs={[{ label: "School Keys", href: SCHOOL_KEYS_PATH }, ...folderCrumbs]}
        items={DRIVE_TESTS.map((number) => {
          const programCounts =
            counts.programs[programCode] ?? counts.programs[programCode.toUpperCase()];
          const count = programCounts?.tests[String(number)] ?? 0;
          return {
            id: String(number),
            name: `Test ${number}`,
            kind: "folder" as const,
            href: testHref(school.id, programCode, number),
            detail: schoolKeyCountLabel(count) ?? "Classes",
          };
        })}
        emptyText="No tests yet."
        searchPlaceholder="Search tests"
      />
    );
  }

  // School → program → test → class-wise keys (sections listed on the row, not separate keys)
  if (schoolId && school && programCode && testNumber != null && organization) {
    const from = testHref(school.id, programCode, testNumber);
    const programName = offeringLabel(school, programCode, organization);

    const sectionsByClass = new Map<number, string[]>();
    for (const section of organization.sections) {
      const code = (section.programCode || "").trim().toUpperCase();
      if (code !== programCode.toUpperCase()) continue;
      const names = sectionsByClass.get(section.classLevel) ?? [];
      names.push(displaySectionName(section.name));
      sectionsByClass.set(section.classLevel, names);
    }
    for (const row of organization.wholeClasses) {
      const code = (row.programCode || "").trim().toUpperCase();
      if (code !== programCode.toUpperCase()) continue;
      if (!sectionsByClass.has(row.classLevel)) sectionsByClass.set(row.classLevel, []);
    }

    const classItems: DriveItem[] = [...sectionsByClass.entries()]
      .sort(([a], [b]) => a - b)
      .map(([classLevel, sectionNames]) => {
        const board = boardsByScope[`class:${classLevel}`];
        const keyRow = board?.items.find((item) => item.platform.testNumber === testNumber);
        const uniqueSections = [...new Set(sectionNames)].sort((a, b) => a.localeCompare(b));
        // e.g. "Class 6  Section A, B, C" — em spaces keep a visible gap in the name cell.
        const sectionsLabel =
          uniqueSections.length > 0 ? `Section ${uniqueSections.join(", ")}` : null;
        const label = sectionsLabel
          ? `Class ${classLevel}\u2003\u2003${sectionsLabel}`
          : `Class ${classLevel}`;
        const createKey = `class:${classLevel}:${testNumber}`;

        if (!keyRow?.platform) {
          return {
            id: `class:${classLevel}`,
            name: label,
            kind: "empty" as const,
            detail: `No ${baseKeyName} yet — add a school key directly`,
            createLabel: "Add school key",
            creating: creatingId === createKey,
            onCreate: () => createSchoolKeyDirect(programCode, classLevel, testNumber, createKey, from),
          };
        }

        const filled = keyRow.schoolKey?.answerCount ?? 0;
        const href = keyRow.schoolKey
          ? documentAnswersHref(SCHOOL_KEYS_PATH, keyRow.schoolKey.id, from)
          : undefined;
        // Orphan school key: platform row was deleted; board still lists the school override.
        const platformMissing = Boolean(
          keyRow.schoolKey && keyRow.platform.id === keyRow.schoolKey.id,
        );

        if (!keyRow.schoolKey || filled === 0) {
          return {
            id: `class:${classLevel}`,
            name: label,
            kind: "empty" as const,
            detail: keyRow.schoolKey
              ? platformMissing
                ? `School key kept · ${baseKeyName} removed`
                : "Draft school key — save answers to keep"
              : `Using ${baseKeyName} · ${keyRow.platform.testId || "no test ID"}`,
            createLabel: keyRow.schoolKey ? "Continue" : "Add school key",
            creating: creatingId === createKey,
            testId: keyRow.platform.testId || "",
            onCreate: () => {
              if (href) {
                router.push(href);
                return;
              }
              if (platformMissing) {
                toast.error(
                  customized
                    ? "Customized key was removed. Re-add it under Answer Keys first."
                    : "Platform key was removed. Re-add it under Answer Keys first.",
                );
                return;
              }
              // Whole-class key (not section-wise).
              openSchoolKey(keyRow.platform.id, null, createKey, from);
            },
          };
        }

        const schoolKey = keyRow.schoolKey;
        const publish = answerKeyPublishMessages("school");
        return {
          id: schoolKey.id,
          name: label,
          kind: "file" as const,
          href,
          detail: schoolKey.published
            ? `School key · Published · ${schoolKey.testId || keyRow.platform.testId}`
            : platformMissing
              ? `School key · Hidden · ${baseKeyName} removed · ${schoolKey.testId || ""}`
              : `School key · Hidden · ${schoolKey.testId || keyRow.platform.testId}`,
          testId: schoolKey.testId || keyRow.platform.testId || "",
          modified: schoolKey.updatedAt,
          published: schoolKey.published,
          publishLabel: `Class ${classLevel} school key`,
          publishMessages: publish,
          onPublish: setAnswerKeyPublishedAction.bind(null, schoolKey.id),
          actions: [
            { label: "Edit answers", href, icon: "edit" as const },
            { label: "View", href, icon: "view" as const },
          ],
        };
      });

    return (
      <DriveBrowser
        breadcrumbs={[{ label: "School Keys", href: SCHOOL_KEYS_PATH }, ...folderCrumbs]}
        items={classItems}
        emptyText={`No classes for ${programName}. Add them on the school profile.`}
        searchPlaceholder="Search classes"
      />
    );
  }

  return (
    <DriveBrowser
      breadcrumbs={[{ label: "School Keys", href: SCHOOL_KEYS_PATH }]}
      items={schools
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((item) => ({
          id: item.id,
          name: item.name,
          kind: "folder" as const,
          href: schoolHref(item.id),
          detail:
            schoolKeyCountLabel(counts.schools[item.id] ?? 0) ??
            `${item.type === "CUSTOMIZED" ? "Customized" : "Regular"} · ${item.code}`,
        }))}
      emptyText="No schools yet."
      searchPlaceholder="Search schools"
    />
  );
}
