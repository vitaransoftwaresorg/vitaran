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
        title="Subject Reports"
        description={
          classLevel != null
            ? `Class ${classLevel} · test percentages and averages`
            : "All classes in your school"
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
        report={report}
      />
    </div>
  );
}
