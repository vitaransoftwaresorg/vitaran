import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ClassResultsBoard } from "@/features/results/class-results-board";
import { RESULTS_PATH } from "@/features/results/constants";
import type { DrivePath } from "@/features/results/drive-path";
import { mergeClassSheets } from "@/features/results/merge-class-sheets";
import { isRegularProgramCode, resultOfferingsForSchool } from "@/features/results/school-program";
import { listSchoolTests } from "@/services/answer-keys";
import { listAdminPrograms } from "@/services/programs";
import { listAdminClassScans } from "@/services/scans";
import { getClassResultTemplate, getResultSheet, listResultSets } from "@/services/results";
import { listSchoolOptions } from "@/services/schools";
import { listAllAdminSchoolStudents } from "@/services/students";
import type { SchoolClassTestRow } from "@/types/answer-key";
import type { ResultSet, ResultSheet } from "@/types/result";

export const metadata: Metadata = { title: "Enter results" };

/** Last-resort headers when the API template is unavailable — prefer live OMR pattern from the server. */
const FALLBACK_COLUMNS = [
  "S.No",
  "Reg No",
  "CandidateName",
  "CLASS",
  "PHYSICS (100M)",
  "CHEMISTRY (100M)",
  "BIOLOGY (100M)",
  "Total Marks (300M)",
  "Percentage",
  "Section Rank",
  "Class Rank",
  "Overall Rank",
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AdminResultEnterPage({
  searchParams,
}: PageProps<"/admin/results/enter">) {
  const query = await searchParams;
  const schoolId = first(query.school);
  const testNumber = Number(first(query.test));
  const classLevel = Number(first(query.class));

  if (
    !schoolId ||
    !UUID.test(schoolId) ||
    !Number.isInteger(testNumber) ||
    testNumber < 1 ||
    testNumber > 18 ||
    !Number.isInteger(classLevel) ||
    classLevel < 1 ||
    classLevel > 12
  ) {
    notFound();
  }

  const [schools, programs, resultSets] = await Promise.all([
    listSchoolOptions(),
    listAdminPrograms(),
    listResultSets({ schoolId, testNumber, limit: 100 }),
  ]);

  const school = schools.find((item) => item.id === schoolId);
  if (!school) notFound();

  const offerings = resultOfferingsForSchool(school, programs).filter((row) =>
    row.classLevels.includes(classLevel),
  );
  const enrolledAtClass = new Set(offerings.map((row) => row.code));

  // Every enrolled program that already has a sheet for this class (save routes per program).
  const classResultSets = resultSets.filter((item) => {
    if (item.school.id !== schoolId || item.testNumber !== testNumber) return false;
    if (!item.classes.some((row) => row.classLevel === classLevel)) return false;
    if (school.type === "CUSTOMIZED" && isRegularProgramCode(item.program ?? undefined, programs)) {
      return false;
    }
    return item.program != null && enrolledAtClass.has(item.program);
  });

  const primarySet: ResultSet | null = classResultSets[0] ?? null;

  const [studentPageRaw, sheetParts, template, scans, schoolTests] = await Promise.all([
    // Full class roster — all sections / programs offered at this class level.
    listAllAdminSchoolStudents(schoolId, {
      classLevel,
      status: "ACTIVE",
    }),
    Promise.all(
      classResultSets.map((set) =>
        getResultSheet(set.id, classLevel).then((sheet) => sheet as ResultSheet | null),
      ),
    ),
    getClassResultTemplate({
      schoolId,
      program: offerings[0]?.code,
      programName: offerings[0]?.name,
      testNumber,
      classLevel,
    }).catch(() => ({
      columns: FALLBACK_COLUMNS,
      testId: undefined as string | undefined,
      rankPeers: { otherClassTotals: [], otherOverallTotals: [] },
    })),
    listAdminClassScans({ schoolId, testNumber, classLevel }),
    listSchoolTests(schoolId).catch(() => ({ tests: [], classSlots: [] })),
  ]);

  const studentPage = {
    ...studentPageRaw,
    items: studentPageRaw.items.filter(
      (row) => !enrolledAtClass.size || enrolledAtClass.has(row.programCode),
    ),
  };

  const sheet = mergeClassSheets(sheetParts.filter((part): part is ResultSheet => part != null));

  const path: DrivePath & { schoolId: string; testNumber: number; classLevel: number } = {
    schoolId,
    testNumber,
    classLevel,
  };

  const backParams = new URLSearchParams();
  backParams.set("school", schoolId);
  backParams.set("test", String(testNumber));
  if (school.type) backParams.set("type", school.type);
  const backHref = `${RESULTS_PATH}?${backParams}`;
  const schoolParams = new URLSearchParams({ school: schoolId });
  if (school.type) schoolParams.set("type", school.type);
  const isPlaceholderTestId = (value: string | null | undefined) => {
    const id = value?.trim() ?? "";
    return !id || id === "-" || /^T-\d+$/i.test(id);
  };
  const sectionTestIds: SchoolClassTestRow[] =
    schoolTests.classSlots.find(
      (slot) => slot.testNumber === testNumber && slot.classLevel === classLevel,
    )?.rows ?? [];
  const classTestId = (() => {
    if (sectionTestIds.length === 1 && !isPlaceholderTestId(sectionTestIds[0]?.testId)) {
      return sectionTestIds[0]!.testId;
    }
    if (sectionTestIds.length > 1) {
      return sectionTestIds.map((row) => row.testId).find((id) => !isPlaceholderTestId(id));
    }
    const fromScans = scans.map((scan) => scan.testId?.trim()).find((id) => id && !isPlaceholderTestId(id));
    if (fromScans) return fromScans;
    const fromTemplate = template.testId?.trim();
    if (fromTemplate && !isPlaceholderTestId(fromTemplate)) return fromTemplate;
    const fromSet = primarySet?.testId?.trim();
    if (fromSet && !isPlaceholderTestId(fromSet)) return fromSet;
    return undefined;
  })();

  const breadcrumbs = [
    { label: school.name, href: `${RESULTS_PATH}?${schoolParams}` },
    {
      label: `Test ${testNumber}`,
      href: backHref,
    },
    {
      label: `Class ${classLevel}`,
      href: `${RESULTS_PATH}/enter?${new URLSearchParams({
        school: schoolId,
        test: String(testNumber),
        class: String(classLevel),
      })}`,
    },
  ];

  return (
    <ClassResultsBoard
      key={`${primarySet?.id ?? "new"}:${path.classLevel}:${classTestId ?? ""}:all-sections`}
      students={studentPage.items}
      columns={template.columns}
      sheet={sheet}
      resultSet={primarySet}
      classResultSets={classResultSets}
      school={school}
      programs={programs}
      path={path}
      backHref={backHref}
      breadcrumbs={breadcrumbs}
      rankPeers={template.rankPeers ?? { otherClassTotals: [], otherOverallTotals: [] }}
      scans={scans}
      resolvedTestId={classTestId}
      sectionTestIds={sectionTestIds}
    />
  );
}
