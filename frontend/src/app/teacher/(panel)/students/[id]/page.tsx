import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { StudentDetailView } from "@/features/students/student-detail-view";
import { verifyTeacherSession } from "@/features/teacher-auth/session";
import { subjectsVisibleToTeacher } from "@/features/teachers/subject-access";
import { getTeacherStudent, getTeacherStudentPerformance } from "@/services/students";

export const metadata: Metadata = { title: "Student" };

export default async function TeacherStudentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [teacher, student, performance] = await Promise.all([
    verifyTeacherSession(),
    getTeacherStudent(id),
    getTeacherStudentPerformance(id).catch(() => []),
  ]);
  if (!student) notFound();

  return (
    <StudentDetailView
      student={student}
      showActions={false}
      backHref="/teacher/students"
      performance={performance}
      portal="teacher"
      subjects={subjectsVisibleToTeacher(teacher, student)}
    />
  );
}
