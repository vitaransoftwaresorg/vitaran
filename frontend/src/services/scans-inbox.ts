import "server-only";
import { adminApi, adminFetch } from "@/services/admin-api";

const BASE = "/admin/scans-inbox";

export type ScanInboxFile = {
  name: string;
  size: number;
  modifiedAt: string;
};

/** Files sitting in the shared /var/scans/incoming folder (dropped there by the Xerox-shop receiver, or uploaded here). */
export function listScansInbox() {
  return adminApi<ScanInboxFile[]>(BASE);
}

export function uploadScanInboxFile(form: FormData) {
  return adminApi<ScanInboxFile>(BASE, { method: "POST", body: form });
}

export function deleteScanInboxFile(name: string) {
  return adminApi<{ deleted: string }>(`${BASE}/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export function deleteAllScanInboxFiles() {
  return adminApi<{ deleted: number }>(BASE, { method: "DELETE" });
}

export function fetchScanInboxFile(name: string) {
  return adminFetch(`${BASE}/${encodeURIComponent(name)}/file`);
}
