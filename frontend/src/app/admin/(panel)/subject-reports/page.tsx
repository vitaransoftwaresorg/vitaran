import type { Metadata } from "next";
import { PageHeader } from "@/features/admin/page-header";
import { ADMIN_SUBJECT_REPORTS_PATH } from "@/features/subject-reports/constants";
import { SubjectReportTabs } from "@/features/subject-reports/subject-report-tabs";
import { SubjectReportsDrive } from "@/features/subject-reports/subject-reports-drive";
import { subjectReportDescription } from "@/features/subject-reports/subject-tabs";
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
  const subjectRaw = first(query.subject)?.trim();
  const subject = subjectRaw ? subjectRaw.toUpperCase() : undefined;

  const schools = await listSchoolOptions();
  const school = schoolId ? schools.find((item) => item.id === schoolId) : undefined;
  const organization = school ? await listAdminSchoolSections(school.id) : null;
  const studentsPage =
    school && classLevel == null
      ? await listAdminSchoolStudents(school.id, { status: "ACTIVE", pageSize: 500 })
      : null;
  const report =
    school && classLevel != null
      ? await getAdminSubjectReport({ schoolId: school.id, classLevel, subject })
      : null;

  const description = school
    ? classLevel != null
      ? subjectReportDescription(classLevel, report?.subject ?? subject, report?.subjects)
      : "Open a class to view the subject report"
    : "Open a school, then a class";

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title={classLevel != null ? `Class ${classLevel}` : "Subject Reports"}
        description={description}
        count={report?.rows.length}
        actions={
          report && classLevel != null ? (
            <SubjectReportTabs
              basePath={ADMIN_SUBJECT_REPORTS_PATH}
              classLevel={classLevel}
              schoolId={school?.id}
              subjects={report.subjects}
              active={report.subject}
            />
          ) : null
        }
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
