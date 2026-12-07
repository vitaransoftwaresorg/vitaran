import { fileResponse } from "@/features/documents/file-response";
import { fetchPendingSchoolsPdf } from "@/services/settings";

export async function GET(request: Request) {
  const kind = new URL(request.url).searchParams.get("kind");
  const upstream = await fetchPendingSchoolsPdf(kind === "results" ? "results" : "students");
  return fileResponse(request, upstream, "Could not create the PDF");
}
