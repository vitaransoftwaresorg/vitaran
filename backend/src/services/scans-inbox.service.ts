import { existsSync, mkdirSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { AppError } from "../utils/app-error.js";

/**
 * Shared folder that the standalone xerox-receiver service (pm2: xerox-receiver, listening on
 * 127.0.0.1:4000 on the VPS) writes scanned sheets into. This app reads/deletes/writes the same
 * folder directly — both processes run on the same host, so no network hop is needed.
 * Override with SCANS_INCOMING_DIR on the VPS if the receiver's folder ever moves.
 * Local dev falls back to a project-local folder since /var/scans isn't present on dev machines.
 */
export const SCANS_INCOMING_DIR = (() => {
  const fromEnv = process.env.SCANS_INCOMING_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  if (process.env.NODE_ENV === "production") return "/var/scans/incoming";
  return path.join(process.cwd(), "data", "scans-incoming");
})();

export function ensureScansIncomingDir() {
  if (!existsSync(SCANS_INCOMING_DIR)) mkdirSync(SCANS_INCOMING_DIR, { recursive: true });
}

export type ScanInboxFileDto = {
  name: string;
  size: number;
  modifiedAt: string;
};

/** Only a plain filename inside the shared folder — no traversal, no subfolders. */
function safeScanPath(name: string) {
  const trimmed = String(name ?? "").trim();
  const base = path.basename(trimmed);
  if (!trimmed || base !== trimmed || base === "." || base === "..") {
    throw new AppError(400, "Invalid file name");
  }
  const full = path.join(SCANS_INCOMING_DIR, base);
  if (path.dirname(full) !== SCANS_INCOMING_DIR) {
    throw new AppError(400, "Invalid file name");
  }
  return full;
}

export async function describeScanFile(fullPath: string): Promise<ScanInboxFileDto> {
  const info = await stat(fullPath);
  return {
    name: path.basename(fullPath),
    size: info.size,
    modifiedAt: info.mtime.toISOString(),
  };
}

export async function listIncomingScans(): Promise<ScanInboxFileDto[]> {
  ensureScansIncomingDir();
  const names = await readdir(SCANS_INCOMING_DIR);
  const rows = await Promise.all(
    names.map(async (name) => {
      const full = path.join(SCANS_INCOMING_DIR, name);
      const info = await stat(full).catch(() => null);
      if (!info?.isFile()) return null;
      return { name, size: info.size, modifiedAt: info.mtime.toISOString() };
    }),
  );
  return rows
    .filter((row): row is ScanInboxFileDto => row !== null)
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

export async function getIncomingScanPath(name: string) {
  const full = safeScanPath(name);
  if (!existsSync(full)) throw new AppError(404, "File not found");
  return full;
}

export async function deleteIncomingScan(name: string) {
  const full = safeScanPath(name);
  if (!existsSync(full)) throw new AppError(404, "File not found");
  await rm(full);
  return { deleted: name };
}

export async function deleteAllIncomingScans() {
  ensureScansIncomingDir();
  const names = await readdir(SCANS_INCOMING_DIR);
  let count = 0;
  for (const name of names) {
    const full = path.join(SCANS_INCOMING_DIR, name);
    const info = await stat(full).catch(() => null);
    if (info?.isFile()) {
      await rm(full);
      count += 1;
    }
  }
  return { deleted: count };
}
