import { fileResponse } from "@/features/documents/file-response";
import { fetchScanInboxFile } from "@/services/scans-inbox";

type Props = { params: Promise<{ name: string }> };

export async function GET(request: Request, { params }: Props) {
  const { name } = await params;
  return fileResponse(request, await fetchScanInboxFile(name), "File not found");
}
