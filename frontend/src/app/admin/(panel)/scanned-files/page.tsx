import type { Metadata } from "next";
import { PageHeader } from "@/features/admin/page-header";
import { ScansInboxBoard } from "@/features/scans-inbox/scans-inbox-board";
import { listScansInbox } from "@/services/scans-inbox";

export const metadata: Metadata = { title: "Scanned files" };

export default async function AdminScannedFilesPage() {
  const files = await listScansInbox();

  return (
    <>
      <PageHeader
        title="Scanned files"
        count={files.length}
        description="Sheets dropped in by the Xerox shop scanner, plus anything uploaded here."
      />
      <ScansInboxBoard initialFiles={files} />
    </>
  );
}
