import "server-only";
import type { ReportCardKind } from "@/features/students/portal";
import { ApiError } from "@/services/api-client";
import { adminApi, adminFetch } from "@/services/admin-api";
import { schoolApi, schoolFetch } from "@/services/school-api";
import { teacherApi, teacherFetch } from "@/services/teacher-api";
import type { SubjectReport } from "@/types/subject-report";
import type {
  CreateStudentInput,
  CreateStudentsBulkInput,
  CreateStudentsBulkResult,
  SchoolStudentCounts,
  Student,
  StudentDetail,
  StudentListResult,
  StudentTestResult,
  UpdateStudentInput,
} from "@/types/student";

export type { ReportCardKind } from "@/features/students/portal";
export type { SchoolStudentCounts } from "@/types/student";

type ListParams = {
  schoolId?: string;
  programId?: string;
  classLevel?: number;
  sectionId?: string;
  wholeClass?: boolean;
  status?: string;
  q?: string;
  page?: number;
  pageSize?: number;
};

function queryString(params: ListParams = {}) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export function listSchoolStudents(params?: ListParams) {
  return schoolApi<StudentListResult>(`/school/students${queryString(params)}`);
}

export function getSchoolStudentCounts() {
  return schoolApi<SchoolStudentCounts>("/school/students/counts");
}

export function getAdminSchoolStudentCounts(schoolId: string) {
  return adminApi<SchoolStudentCounts>(
    `/schools/${encodeURIComponent(schoolId)}/students/counts`,
  );
}

export async function getSchoolStudent(id: string): Promise<StudentDetail | null> {
  try {
    return await schoolApi<StudentDetail>(`/school/students/${encodeURIComponent(id)}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

export function createSchoolStudent(input: CreateStudentInput) {
  return schoolApi<StudentDetail>("/school/students", { method: "POST", body: input });
}

export function createSchoolStudentsBulk(input: CreateStudentsBulkInput) {
  return schoolApi<CreateStudentsBulkResult>("/school/students/bulk", {
    method: "POST",
    body: input,
  });
}

export function updateSchoolStudent(id: string, input: UpdateStudentInput) {
  return schoolApi<StudentDetail>(`/school/students/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
  });
}

export function deleteSchoolStudent(id: string) {
  return schoolApi<{ ok: true }>(`/school/students/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** Delete all students in a section — class/section setup stays. */
export function deleteSchoolSectionStudents(sectionId: string) {
  return schoolApi<{ ok: true; deleted: number }>(
    `/school/students/sections/${encodeURIComponent(sectionId)}`,
    { method: "DELETE" },
  );
}

/** Delete all students in a class — class/section setup stays. */
export function deleteSchoolClassStudents(classLevel: number) {
  return schoolApi<{ ok: true; deleted: number }>(
    `/school/students/classes/${encodeURIComponent(String(classLevel))}`,
    { method: "DELETE" },
  );
}

export function listAdminSchoolStudents(schoolId: string, params?: ListParams) {
  return adminApi<StudentListResult>(
    `/schools/${encodeURIComponent(schoolId)}/students${queryString(params)}`,
  );
}

/** Full ACTIVE class roster for Results / OMR — pages past the API 500-row cap. */
export async function listAllAdminSchoolStudents(
  schoolId: string,
  params: Omit<ListParams, "page" | "pageSize"> = {},
) {
  const pageSize = 500;
  const first = await listAdminSchoolStudents(schoolId, { ...params, page: 1, pageSize });
  const totalPages = first.pagination.totalPages;
  const rest =
    totalPages > 1
      ? await Promise.all(
          Array.from({ length: totalPages - 1 }, (_, index) =>
            listAdminSchoolStudents(schoolId, {
              ...params,
              page: index + 2,
              pageSize,
            }),
          ),
        )
      : [];
  const items = [...first.items, ...rest.flatMap((page) => page.items)];
  return {
    items,
    pagination: {
      ...first.pagination,
      page: 1,
      pageSize: items.length || pageSize,
      total: first.pagination.total,
      totalPages: 1,
    },
  } satisfies StudentListResult;
}

export function listAdminStudents(params?: ListParams) {
  return adminApi<StudentListResult>(`/students${queryString(params)}`);
}

export async function getAdminSchoolStudent(
  schoolId: string,
  id: string,
): Promise<StudentDetail | null> {
  try {
    return await adminApi<StudentDetail>(
      `/schools/${encodeURIComponent(schoolId)}/students/${encodeURIComponent(id)}`,
    );
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

export function createAdminSchoolStudent(schoolId: string, input: CreateStudentInput) {
  return adminApi<StudentDetail>(`/schools/${encodeURIComponent(schoolId)}/students`, {
    method: "POST",
    body: input,
  });
}

export function createAdminSchoolStudentsBulk(
  schoolId: string,
  input: CreateStudentsBulkInput,
) {
  return adminApi<CreateStudentsBulkResult>(
    `/schools/${encodeURIComponent(schoolId)}/students/bulk`,
    { method: "POST", body: input },
  );
}

export function updateAdminSchoolStudent(
  schoolId: string,
  id: string,
  input: UpdateStudentInput,
) {
  return adminApi<StudentDetail>(
    `/schools/${encodeURIComponent(schoolId)}/students/${encodeURIComponent(id)}`,
    { method: "PATCH", body: input },
  );
}

export function deleteAdminSchoolStudent(schoolId: string, id: string) {
  return adminApi<{ ok: true }>(
    `/schools/${encodeURIComponent(schoolId)}/students/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export function deleteAdminSectionStudents(schoolId: string, sectionId: string) {
  return adminApi<{ ok: true; deleted: number }>(
    `/schools/${encodeURIComponent(schoolId)}/students/sections/${encodeURIComponent(sectionId)}`,
    { method: "DELETE" },
  );
}

export function deleteAdminClassStudents(schoolId: string, classLevel: number) {
  return adminApi<{ ok: true; deleted: number }>(
    `/schools/${encodeURIComponent(schoolId)}/students/classes/${encodeURIComponent(String(classLevel))}`,
    { method: "DELETE" },
  );
}

export async function getAdminStudent(id: string): Promise<StudentDetail | null> {
  try {
    return await adminApi<StudentDetail>(`/students/${encodeURIComponent(id)}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

export function updateAdminStudent(id: string, input: UpdateStudentInput) {
  return adminApi<StudentDetail>(`/students/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: input,
  });
}

export function deleteAdminStudent(id: string) {
  return adminApi<{ ok: true }>(`/students/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function listTeacherStudents(params?: ListParams) {
  return teacherApi<StudentListResult>(`/teacher/students${queryString(params)}`);
}

async function orNull<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

export function getAdminStudentPerformance(id: string) {
  return adminApi<StudentTestResult[]>(`/students/${encodeURIComponent(id)}/performance`);
}

export function getSchoolStudentPerformance(id: string) {
  return schoolApi<StudentTestResult[]>(`/school/students/${encodeURIComponent(id)}/performance`);
}

/** Teachers only open students in their assigned or class-teacher classes. */
export function getTeacherStudent(id: string) {
  return orNull(teacherApi<StudentDetail>(`/teacher/students/${encodeURIComponent(id)}`));
}

export function getTeacherStudentPerformance(id: string) {
  return teacherApi<StudentTestResult[]>(`/teacher/students/${encodeURIComponent(id)}/performance`);
}

/** Exact registration-number matches (all schools when admin has no school filter). */
export async function findStudentsByRoll(
  portal: "admin" | "school" | "teacher",
  roll: string,
  schoolId?: string,
) {
  const params = { q: roll, pageSize: 20, status: "ACTIVE" };
  const result =
    portal === "school"
      ? await listSchoolStudents(params)
      : portal === "teacher"
        ? await listTeacherStudents(params)
        : await (schoolId ? listAdminSchoolStudents(schoolId, params) : listAdminStudents(params));
  const fold = (value: string) => value.trim().toLowerCase();
  return result.items.filter((student) => fold(student.rollNo) === fold(roll));
}

/** Exact registration-number match, used to open a student from a result sheet row. */
export async function findStudentIdByRoll(
  portal: "admin" | "school" | "teacher",
  roll: string,
  schoolId?: string,
) {
  const matches = await findStudentsByRoll(portal, roll, schoolId);
  return matches[0]?.id ?? null;
}

export type { Student, StudentDetail, StudentTestResult };

export function fetchAdminStudentPdf(id: string) {
  return adminFetch(`/students/${encodeURIComponent(id)}/pdf`);
}

export function fetchSchoolStudentPdf(id: string) {
  return schoolFetch(`/school/students/${encodeURIComponent(id)}/pdf`);
}

export function fetchTeacherStudentPdf(id: string) {
  return teacherFetch(`/teacher/students/${encodeURIComponent(id)}/pdf`);
}

/** All test-wise rank cards for one student (one PDF). */
export function fetchAdminStudentRankCards(id: string) {
  return adminFetch(`/students/${encodeURIComponent(id)}/rank-cards`);
}

export function fetchSchoolStudentRankCards(id: string) {
  return schoolFetch(`/school/students/${encodeURIComponent(id)}/rank-cards`);
}

export function fetchTeacherStudentRankCards(id: string) {
  return teacherFetch(`/teacher/students/${encodeURIComponent(id)}/rank-cards`);
}

function reportCardsQuery(
  kind: ReportCardKind,
  options?: { ids?: string[]; subject?: string; test?: number },
) {
  const query = new URLSearchParams({ kind });
  if (options?.ids?.length) query.set("ids", options.ids.join(","));
  if (options?.subject) query.set("subject", options.subject);
  if (options?.test != null) query.set("test", String(options.test));
  return query.toString();
}

export function fetchAdminStudentReportCard(
  id: string,
  kind: ReportCardKind,
  subject?: string,
  test?: number,
) {
  return adminFetch(
    `/students/${encodeURIComponent(id)}/report-cards?${reportCardsQuery(kind, { subject, test })}`,
  );
}

export function fetchSchoolStudentReportCard(
  id: string,
  kind: ReportCardKind,
  subject?: string,
  test?: number,
) {
  return schoolFetch(
    `/school/students/${encodeURIComponent(id)}/report-cards?${reportCardsQuery(kind, { subject, test })}`,
  );
}

export function fetchTeacherStudentReportCard(
  id: string,
  kind: ReportCardKind,
  subject?: string,
  test?: number,
) {
  return teacherFetch(
    `/teacher/students/${encodeURIComponent(id)}/report-cards?${reportCardsQuery(kind, { subject, test })}`,
  );
}

export function fetchAdminStudentsReportCards(
  ids: string[],
  kind: ReportCardKind,
  subject?: string,
  test?: number,
) {
  return adminFetch(`/students/report-cards?${reportCardsQuery(kind, { ids, subject, test })}`);
}

export function fetchSchoolStudentsReportCards(
  ids: string[],
  kind: ReportCardKind,
  subject?: string,
  test?: number,
) {
  return schoolFetch(`/school/students/report-cards?${reportCardsQuery(kind, { ids, subject, test })}`);
}

export function fetchTeacherStudentsReportCards(
  ids: string[],
  kind: ReportCardKind,
  subject?: string,
  test?: number,
) {
  return teacherFetch(`/teacher/students/report-cards?${reportCardsQuery(kind, { ids, subject, test })}`);
}

/** School-wide or one-class (all sections) roster PDF. */
export function fetchAdminSchoolRosterPdf(schoolId: string, classLevel?: number) {
  const search = new URLSearchParams();
  if (classLevel != null) search.set("classLevel", String(classLevel));
  const q = search.toString();
  return adminFetch(
    `/schools/${encodeURIComponent(schoolId)}/students/roster-pdf${q ? `?${q}` : ""}`,
  );
}

export function fetchSchoolRosterPdf(classLevel?: number) {
  const search = new URLSearchParams();
  if (classLevel != null) search.set("classLevel", String(classLevel));
  const q = search.toString();
  return schoolFetch(`/school/students/roster-pdf${q ? `?${q}` : ""}`);
}

/** `ids` is a comma-separated list of student ids, in print order. */
export function fetchAdminStudentProfilesPdf(ids: string) {
  return adminFetch(`/students/profiles/pdf?ids=${encodeURIComponent(ids)}`);
}

export function fetchSchoolStudentProfilesPdf(ids: string) {
  return schoolFetch(`/school/students/profiles/pdf?ids=${encodeURIComponent(ids)}`);
}

export function fetchTeacherStudentProfilesPdf(ids: string) {
  return teacherFetch(`/teacher/students/profiles/pdf?ids=${encodeURIComponent(ids)}`);
}

type SubjectReportParams = {
  schoolId?: string;
  classLevel: number;
  sectionId?: string;
  /** ALL | MATHEMATICS | PHYSICS | CHEMISTRY | BIOLOGY */
  subject?: string;
};

function subjectReportQuery(params: SubjectReportParams) {
  const search = new URLSearchParams();
  search.set("classLevel", String(params.classLevel));
  if (params.schoolId) search.set("schoolId", params.schoolId);
  if (params.sectionId) search.set("sectionId", params.sectionId);
  if (params.subject) search.set("subject", params.subject);
  return `?${search}`;
}

export function getAdminSubjectReport(params: SubjectReportParams) {
  return adminApi<SubjectReport>(`/students/subject-report${subjectReportQuery(params)}`);
}

export function getSchoolSubjectReport(params: SubjectReportParams) {
  return schoolApi<SubjectReport>(`/school/students/subject-report${subjectReportQuery(params)}`);
}

export function getTeacherSubjectReport(params: SubjectReportParams) {
  return teacherApi<SubjectReport>(`/teacher/students/subject-report${subjectReportQuery(params)}`);
}
