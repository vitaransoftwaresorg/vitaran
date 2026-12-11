import { fileResponse } from "@/features/documents/file-response";
import { fetchScanPdf } from "@/services/scans";

type Props = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Props) {
  const { id } = await params;
  const kind = new URL(request.url).searchParams.get("kind") ?? "preview";
  return fileResponse(request, await fetchScanPdf("teacher", id, kind), "OMR not found");
}
