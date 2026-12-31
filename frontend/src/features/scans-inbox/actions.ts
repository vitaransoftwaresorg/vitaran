"use server";

import { revalidatePath } from "next/cache";
import * as scansInboxService from "@/services/scans-inbox";
import type { ScanInboxFile } from "@/services/scans-inbox";

const SCANS_INBOX_PATH = "/admin/scanned-files";

export async function uploadScanInboxFileAction(
  formData: FormData,
): Promise<{ ok: true; file: ScanInboxFile } | { ok: false; message: string }> {
  try {
    const file = await scansInboxService.uploadScanInboxFile(formData);
    revalidatePath(SCANS_INBOX_PATH);
    return { ok: true, file };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not upload this file.";
    return { ok: false, message };
  }
}

export async function deleteScanInboxFileAction(
  name: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await scansInboxService.deleteScanInboxFile(name);
    revalidatePath(SCANS_INBOX_PATH);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not delete this file.";
    return { ok: false, message };
  }
}

export async function deleteAllScanInboxFilesAction(): Promise<
  { ok: true; deleted: number } | { ok: false; message: string }
> {
  try {
    const result = await scansInboxService.deleteAllScanInboxFiles();
    revalidatePath(SCANS_INBOX_PATH);
    return { ok: true, deleted: result.deleted };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not delete these files.";
    return { ok: false, message };
  }
}
