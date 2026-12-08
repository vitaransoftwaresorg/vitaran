import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ClassResultsBoard } from "@/features/results/class-results-board";
import { RESULTS_PATH } from "@/features/results/constants";
import type { DrivePath } from "@/features/results/drive-path";
import { isRegularProgramCode, resultProgramFields } from "@/features/results/school-program";
import { listSchoolTests } from "@/services/answer-keys";
import { listAdminPrograms } from "@/services/programs";
import { listAdminClassScans } from "@/services/scans";
import { getClassResultTemplate, getResultSheet, listResultSets } from "@/services/results";
import { listSchoolOptions } from "@/services/schools";
import { listAllAdminSchoolStudents } from "@/services/students";
import type { SchoolClassTestRow } from "@/types/answer-key";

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
  const program = first(query.program)?.trim() || undefined;
  const sectionId = first(query.section)?.trim() || undefined;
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

  // Customized schools never bind to a regular catalog program.
  const programFields = resultProgramFields(school, programs, program);
  const effectiveProgram =
    programFields.program ??
    (school.type === "CUSTOMIZED" && program && isRegularProgramCode(program, programs)
      ? undefined
      : program);

  // Same ACTIVE class roster as Students — scoped to this result’s program so multi-program
  // schools don’t list every program’s students in one class sheet.
  // When nav opens a section row (different Test ID / program), only that section’s students.
  const programId = effectiveProgram
    ? programs.find((item) => item.code === effectiveProgram)?.id
    : undefined;
  const resultSet =
    resultSets.find((item) => {
      if (item.school.id !== schoolId || item.testNumber !== testNumber) return false;
      if (school.type === "CUSTOMIZED" && isRegularProgramCode(item.program ?? undefined, programs)) {
        return false;
      }
      if (effectiveProgram) return item.program === effectiveProgram;
      if (programFields.programName) {
        return item.programName === programFields.programName || !item.program;
      }
      return true;
    }) ?? null;

  // Roster + sheet/scans/tests in parallel — was a waterfall that made enter feel slow.
  const [studentPageRaw, sheet, template, scans, schoolTests] = await Promise.all([
    listAllAdminSchoolStudents(schoolId, {
      classLevel,
      status: "ACTIVE",
      ...(programId ? { programId } : {}),
      ...(sectionId ? { sectionId } : {}),
    }),
    resultSet?.classes.some((item) => item.classLevel === classLevel)
      ? getResultSheet(resultSet.id, classLevel)
      : Promise.resolve(null),
    getClassResultTemplate({
      schoolId,
      program: programFields.program,
      programName: programFields.programName,
      testNumber,
      classLevel,
    }).catch(() => ({ columns: FALLBACK_COLUMNS, testId: undefined as string | undefined })),
    listAdminClassScans({ schoolId, testNumber, classLevel, program: effectiveProgram }),
    listSchoolTests(schoolId).catch(() => ({ tests: [], classSlots: [] })),
  ]);
  const studentPage = {
    ...studentPageRaw,
    items:
      effectiveProgram
        ? studentPageRaw.items.filter((row) => row.programCode === effectiveProgram)
        : studentPageRaw.items,
  };

  const path: DrivePath & { schoolId: string; testNumber: number; classLevel: number } = {
    program: effectiveProgram,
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
    if (sectionId) {
      const forSection = sectionTestIds.find((row) => row.sectionId === sectionId);
      if (forSection && !isPlaceholderTestId(forSection.testId)) return forSection.testId;
    }
    if (sectionTestIds.length === 1 && !isPlaceholderTestId(sectionTestIds[0]?.testId)) {
      return sectionTestIds[0]!.testId;
    }
    if (sectionTestIds.length > 1) {
      // Multiple section IDs — header lists them; save uses the first real one.
      return sectionTestIds.map((row) => row.testId).find((id) => !isPlaceholderTestId(id));
    }
    const fromScans = scans.map((scan) => scan.testId?.trim()).find((id) => id && !isPlaceholderTestId(id));
    if (fromScans) return fromScans;
    const fromTemplate = template.testId?.trim();
    if (fromTemplate && !isPlaceholderTestId(fromTemplate)) return fromTemplate;
    const fromSet = resultSet?.testId?.trim();
    if (fromSet && !isPlaceholderTestId(fromSet)) return fromSet;
    return undefined;
  })();
  // Folder levels only — Test ID lives on the enter/result page header, not in nav.
  const breadcrumbs = [
    { label: school.name, href: `${RESULTS_PATH}?${schoolParams}` },
    {
      label: `Test ${testNumber}`,
      href: backHref,
    },
    { label: `Class ${classLevel}`, href: `${RESULTS_PATH}/enter?${new URLSearchParams({
      school: schoolId,
      test: String(testNumber),
      class: String(classLevel),
      ...(effectiveProgram ? { program: effectiveProgram } : {}),
    })}` },
  ];

  return (
    <ClassResultsBoard
      // Stable key — scan/student count in the key remounted the whole board on every
      // LiveRefresh and wiped in-progress typing (felt like lag / freezes).
      key={`${resultSet?.id ?? "new"}:${path.classLevel}:${classTestId ?? ""}:${sectionId ?? ""}`}
      students={studentPage.items}
      columns={template.columns}
      sheet={sheet}
      resultSet={resultSet}
      school={school}
      programs={programs}
      path={path}
      backHref={backHref}
      breadcrumbs={breadcrumbs}
      scans={scans}
      resolvedTestId={classTestId}
      sectionTestIds={sectionTestIds}
    />
  );
}
