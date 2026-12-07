import { fileResponse } from "@/features/documents/file-response";
import { fetchPendingSchoolsPdf } from "@/services/settings";

export async function GET(request: Request) {
  return fileResponse(request, await fetchPendingSchoolsPdf(), "Could not create the PDF");
}
