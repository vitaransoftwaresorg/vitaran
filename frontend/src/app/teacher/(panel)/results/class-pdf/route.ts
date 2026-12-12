import { fileResponse } from "@/features/documents/file-response";
import { fetchClassResultPdf } from "@/services/results";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const bySection = query.get("bySection") === "1" || query.get("bySection") === "true";
  const upstream = await fetchClassResultPdf(query.get("set") ?? "", Number(query.get("class")), "teacher", {
    bySection,
  });
  return fileResponse(request, upstream, "No results saved for this class yet");
}
