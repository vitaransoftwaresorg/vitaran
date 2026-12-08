import type { Metadata } from "next";
import { PageHeader } from "@/features/admin/page-header";
import { ADMIN_SUBJECT_REPORTS_PATH } from "@/features/subject-reports/constants";
import { SubjectReportsDrive } from "@/features/subject-reports/subject-reports-drive";
import { listAdminSchoolSections } from "@/services/sections";
import { listSchoolOptions } from "@/services/schools";
import { getAdminSubjectReport, listAdminSchoolStudents } from "@/services/students";

export const metadata: Metadata = { title: "Subject Reports" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function AdminSubjectReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const schoolIdRaw = first(query.school);
  const schoolId = schoolIdRaw && UUID.test(schoolIdRaw) ? schoolIdRaw : undefined;
  const classLevelRaw = Number(first(query.class));
  const classLevel =
    Number.isInteger(classLevelRaw) && classLevelRaw >= 1 && classLevelRaw <= 12
      ? classLevelRaw
      : undefined;

  const schools = await listSchoolOptions();
  const school = schoolId ? schools.find((item) => item.id === schoolId) : undefined;
  const organization = school ? await listAdminSchoolSections(school.id) : null;
  const studentsPage =
    school && classLevel == null
      ? await listAdminSchoolStudents(school.id, { status: "ACTIVE", pageSize: 500 })
      : null;
  const report =
    school && classLevel != null
      ? await getAdminSubjectReport({ schoolId: school.id, classLevel })
      : null;

  const description = school
    ? classLevel != null
      ? `Class ${classLevel} · test percentages and averages`
      : "Open a class to view the subject report"
    : "Open a school, then a class";

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title={classLevel != null ? `Class ${classLevel}` : "Subject Reports"}
        description={description}
        count={report?.rows.length}
      />
      <SubjectReportsDrive
        basePath={ADMIN_SUBJECT_REPORTS_PATH}
        schools={schools}
        schoolId={school?.id}
        schoolName={school?.name}
        classLevel={classLevel}
        organization={organization}
        students={studentsPage?.items ?? []}
        report={report}
      />
    </div>
  );
}
