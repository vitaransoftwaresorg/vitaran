import type { Metadata } from "next";
import { PageHeader } from "@/features/admin/page-header";
import { verifySchoolSession } from "@/features/school-auth/session";
import { SCHOOL_SUBJECT_REPORTS_PATH } from "@/features/subject-reports/constants";
import { SubjectReportsDrive } from "@/features/subject-reports/subject-reports-drive";
import { listSchoolClassOrganization } from "@/services/sections";
import { getSchoolSubjectReport, listSchoolStudents } from "@/services/students";

export const metadata: Metadata = { title: "Subject Reports" };

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/** Every class this school offers — subject reports must list them all. */
function enrolledClassLevels(school: Awaited<ReturnType<typeof verifySchoolSession>>) {
  const levels = new Set<number>();
  for (const offering of school.schoolPrograms ?? []) {
    for (const row of offering.classes ?? []) {
      if (row.classLevel >= 1 && row.classLevel <= 12) levels.add(row.classLevel);
    }
    const from = offering.classFrom;
    const to = offering.classTo;
    if (from >= 1 && to >= from && to <= 12) {
      for (let level = from; level <= to; level += 1) levels.add(level);
    }
  }
  return [...levels].sort((a, b) => a - b);
}

export default async function SchoolSubjectReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const classLevelRaw = Number(first(query.class));
  const classLevel =
    Number.isInteger(classLevelRaw) && classLevelRaw >= 1 && classLevelRaw <= 12
      ? classLevelRaw
      : undefined;

  const school = await verifySchoolSession();
  const allLevels = enrolledClassLevels(school);
  const organization = await listSchoolClassOrganization();
  const studentsPage =
    classLevel == null
      ? await listSchoolStudents({ status: "ACTIVE", pageSize: 500 })
      : null;
  const report =
    classLevel != null ? await getSchoolSubjectReport({ classLevel }) : null;

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title={classLevel != null ? `Class ${classLevel}` : "Subject Reports"}
        description={
          classLevel != null
            ? "Test percentages and averages"
            : "Open a class — each folder shows its program name"
        }
        count={report?.rows.length}
      />
      <SubjectReportsDrive
        basePath={SCHOOL_SUBJECT_REPORTS_PATH}
        schoolId={school.id}
        schoolName={school.name}
        classLevel={classLevel}
        organization={organization}
        students={studentsPage?.items ?? []}
        programOfferings={school.schoolPrograms}
        ensureClassLevels={allLevels}
        includeSchoolParam={false}
        report={report}
      />
    </div>
  );
}
