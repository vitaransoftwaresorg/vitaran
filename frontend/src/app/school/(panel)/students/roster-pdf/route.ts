import { fileResponse } from "@/features/documents/file-response";
import { fetchSchoolRosterPdf } from "@/services/students";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const classRaw = Number(url.searchParams.get("class"));
  const classLevel =
    Number.isInteger(classRaw) && classRaw >= 1 && classRaw <= 12 ? classRaw : undefined;

  return fileResponse(
    request,
    await fetchSchoolRosterPdf(classLevel),
    "Could not create the student roster PDF",
  );
}
