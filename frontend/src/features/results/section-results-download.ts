"use client";

import { toast } from "sonner";
import { RESULTS_PATH } from "./constants";

type CardTarget = {
  resultSetId: string;
  classLevel: number;
  basePath?: string;
};

function fileNameFrom(disposition: string | null, fallback: string) {
  const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // keep going
    }
  }
  return disposition?.match(/filename="?([^";]+)"?/i)?.[1] ?? fallback;
}

export function sectionResultsHref(target: CardTarget) {
  const query = new URLSearchParams({
    set: target.resultSetId,
    class: String(target.classLevel),
    download: "1",
  });
  return `${target.basePath ?? RESULTS_PATH}/section-results?${query}`;
}

function triggerBlobDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

type DirHandle = {
  getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<DirHandle>;
  getFileHandle: (
    name: string,
    opts?: { create?: boolean },
  ) => Promise<{
    createWritable: () => Promise<{ write: (data: BufferSource) => Promise<void>; close: () => Promise<void> }>;
  }>;
};

async function writeEntry(root: DirHandle, path: string, data: Uint8Array) {
  const parts = path.split("/").filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return;
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create: true });
  }
  const fileHandle = await dir.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  // Copy into a fresh ArrayBuffer-backed view (TS DOM BufferSource typing).
  await writable.write(Uint8Array.from(data));
  await writable.close();
}

async function unpackZipToDir(root: DirHandle, zipBlob: Blob, suggestedFolderName: string) {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(zipBlob);
  const entries = Object.entries(zip.files).filter(([, entry]) => !entry.dir);
  if (!entries.length) throw new Error("No PDFs in section results");

  const hasNested = entries.some(([path]) => path.includes("/"));
  if (hasNested) {
    for (const [path, entry] of entries) {
      await writeEntry(root, path, await entry.async("uint8array"));
    }
    return;
  }

  const folderName = suggestedFolderName.replace(/\.zip$/i, "") || "section-results";
  const dir = await root.getDirectoryHandle(folderName, { create: true });
  for (const [path, entry] of entries) {
    await writeEntry(dir, path, await entry.async("uint8array"));
  }
}

/**
 * Saves section result PDFs into a real folder (Chromium), else downloads the zip.
 * Files: schoolname-t5-class-6A-results.pdf, schoolname-t5-class-6B-results.pdf, …
 *
 * Opens the folder picker immediately (must stay in the click gesture), then fetches.
 */
export async function downloadSectionResultsFolder(target: CardTarget) {
  const pick = (window as Window & { showDirectoryPicker?: () => Promise<DirHandle> }).showDirectoryPicker;
  let root: DirHandle | null = null;
  if (pick) {
    try {
      root = await pick();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false;
      root = null;
    }
  }

  const href = sectionResultsHref(target);
  const response = await fetch(href, { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) {
    const message = ((await response.text()) || "").trim() || "No results saved for this class yet";
    toast.error(message);
    return false;
  }

  const blob = await response.blob();
  const zipName = fileNameFrom(response.headers.get("Content-Disposition"), "section-results.zip");
  const folderHint = zipName.replace(/\.zip$/i, "");

  if (root) {
    try {
      await unpackZipToDir(root, blob, folderHint);
      toast.success("Section results saved to folder");
      return true;
    } catch (error) {
      console.warn("Folder write failed, downloading zip instead", error);
    }
  }

  triggerBlobDownload(blob, zipName.endsWith(".zip") ? zipName : `${folderHint}.zip`);
  toast.success("Section results downloaded — unzip for separate section PDFs");
  return true;
}
