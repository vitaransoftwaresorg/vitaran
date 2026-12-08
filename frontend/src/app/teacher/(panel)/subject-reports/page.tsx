import type { Metadata } from "next";
import { PageHeader } from "@/features/admin/page-header";
import { verifyTeacherSession } from "@/features/teacher-auth/session";
import { TEACHER_SUBJECT_REPORTS_PATH } from "@/features/subject-reports/constants";
import { SubjectReportTabs } from "@/features/subject-reports/subject-report-tabs";
import { SubjectReportsDrive } from "@/features/subject-reports/subject-reports-drive";
import { subjectReportDescription } from "@/features/subject-reports/subject-tabs";
import { listTeacherClassOrganization } from "@/services/sections";
import { getTeacherSubjectReport, listTeacherStudents } from "@/services/students";
import type { ClassOrganization } from "@/types/section";

export const metadata: Metadata = { title: "Subject Reports" };

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/** Keep only classes this teacher is assigned to (subject or class teacher). */
function assignedOrganization(
  organization: ClassOrganization,
  classLevels: Set<number>,
): ClassOrganization {
  return {
    ...organization,
    sections: organization.sections.filter((row) => classLevels.has(row.classLevel)),
    wholeClasses: organization.wholeClasses.filter((row) => classLevels.has(row.classLevel)),
  };
}

export default async function TeacherSubjectReportsPage({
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
  const subjectRaw = first(query.subject)?.trim();
  const subject = subjectRaw ? subjectRaw.toUpperCase() : undefined;

  const teacher = await verifyTeacherSession();
  const assignedLevels = [
    ...new Set([
      ...teacher.assignments.map((row) => row.classLevel),
      ...(teacher.classTeacherSections ?? []).map((row) => row.classLevel),
    ]),
  ]
    .filter((level) => level >= 1 && level <= 12)
    .sort((a, b) => a - b);
  const assignedSet = new Set(assignedLevels);
  const allowedClass =
    classLevel != null && assignedSet.has(classLevel) ? classLevel : undefined;

  const organization = assignedOrganization(
    await listTeacherClassOrganization(),
    assignedSet,
  );
  const studentsPage =
    allowedClass == null
      ? await listTeacherStudents({ status: "ACTIVE", pageSize: 500 })
      : null;
  const report =
    allowedClass != null
      ? await getTeacherSubjectReport({ classLevel: allowedClass, subject })
      : null;

  return (
    <div className="w-full space-y-4">
      <PageHeader
        title={allowedClass != null ? `Class ${allowedClass}` : "Subject Reports"}
        description={
          allowedClass != null
            ? subjectReportDescription(
                allowedClass,
                report?.subject ?? subject,
                report?.subjects,
              )
            : assignedLevels.length > 0
              ? "Your assigned classes"
              : "No classes are assigned to you yet"
        }
        count={report?.rows.length}
        actions={
          report && allowedClass != null ? (
            <SubjectReportTabs
              basePath={TEACHER_SUBJECT_REPORTS_PATH}
              classLevel={allowedClass}
              includeSchoolParam={false}
              subjects={report.subjects}
              active={report.subject}
            />
          ) : null
        }
      />
      <SubjectReportsDrive
        basePath={TEACHER_SUBJECT_REPORTS_PATH}
        schoolId={teacher.school.id}
        schoolName={teacher.school.name}
        classLevel={allowedClass}
        organization={organization}
        students={studentsPage?.items ?? []}
        programOfferings={teacher.school.schoolPrograms}
        ensureClassLevels={assignedLevels}
        includeSchoolParam={false}
        report={report}
      />
    </div>
  );
}
