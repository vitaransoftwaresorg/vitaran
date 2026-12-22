import { fileResponse } from "@/features/documents/file-response";
import { fetchClassMarksMessageExcel } from "@/services/results";

/** Admin only — school and teacher portals have no route for this sheet. */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const upstream = await fetchClassMarksMessageExcel(query.get("set") ?? "", Number(query.get("class")));
  return fileResponse(request, upstream, "No students in this class yet");
}
