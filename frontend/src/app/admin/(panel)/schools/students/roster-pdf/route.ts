import { fileResponse } from "@/features/documents/file-response";
import { fetchAdminSchoolRosterPdf } from "@/services/students";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const schoolId = url.searchParams.get("school")?.trim() ?? "";
  const classRaw = Number(url.searchParams.get("class"));
  const classLevel =
    Number.isInteger(classRaw) && classRaw >= 1 && classRaw <= 12 ? classRaw : undefined;

  if (!schoolId) {
    return new Response("school is required", { status: 400 });
  }

  return fileResponse(
    request,
    await fetchAdminSchoolRosterPdf(schoolId, classLevel),
    "Could not create the student roster PDF",
  );
}
