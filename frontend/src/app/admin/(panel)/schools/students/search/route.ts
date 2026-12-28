import { unstable_rethrow } from "next/navigation";
import { listAdminSchoolStudents } from "@/services/students";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Students page search inside one school: matches by name or registration number. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
  const school = url.searchParams.get("school")?.trim() ?? "";
  if (!UUID.test(school)) {
    return Response.json({ message: "Open a school to search by name" }, { status: 400 });
  }
  if (q.length < 2) return Response.json({ matches: [] });

  try {
    const result = await listAdminSchoolStudents(school, { q, pageSize: 50, status: "ACTIVE" });
    const needle = q.toLowerCase();
    const matches = result.items
      .filter(
        (student) =>
          student.name.toLowerCase().includes(needle) ||
          student.rollNo.toLowerCase().includes(needle),
      )
      .slice(0, 10)
      .map((student) => ({
        id: student.id,
        name: student.name,
        rollNo: student.rollNo,
        classLevel: student.classLevel,
        sectionName: student.sectionName,
      }));
    return Response.json({ matches });
  } catch (error) {
    unstable_rethrow(error);
    return Response.json({ message: "Could not search students" }, { status: 502 });
  }
}
