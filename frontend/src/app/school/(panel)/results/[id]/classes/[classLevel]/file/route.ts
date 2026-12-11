import { fileResponse } from "@/features/documents/file-response";
import { fetchSchoolResultSheetFile } from "@/services/results";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; classLevel: string }> },
) {
  const { id, classLevel } = await params;
  return fileResponse(
    request,
    await fetchSchoolResultSheetFile(id, Number(classLevel)),
    "Result not found",
  );
}
