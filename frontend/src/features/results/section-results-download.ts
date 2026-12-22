"use client";

import { toast } from "sonner";
import { RESULTS_PATH } from "./constants";

type CardTarget = {
  resultSetId: string;
  classLevel: number;
  basePath?: string;
};

export type SectionFileFormat = "pdf" | "excel";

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

/** Zip with one file per section: PDFs from `section-results`, .xlsx from `class-excel?bySection=1`. */
export function sectionResultsHref(target: CardTarget, format: SectionFileFormat = "pdf") {
  const query = new URLSearchParams({
    set: target.resultSetId,
    class: String(target.classLevel),
    download: "1",
  });
  const base = target.basePath ?? RESULTS_PATH;
  if (format === "excel") {
    query.set("bySection", "1");
    return `${base}/class-excel?${query}`;
  }
  return `${base}/section-results?${query}`;
}

function triggerBlobDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/**
 * One zip with a file per section — e.g. School-Class-6-Test-5-section-results.zip holding
 * School-Class-6-A-Test-5-results.pdf, School-Class-6-B-Test-5-results.pdf.
 */
export async function downloadSectionResultFiles(target: CardTarget, format: SectionFileFormat = "pdf") {
  const response = await fetch(sectionResultsHref(target, format), {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) {
    const message = ((await response.text()) || "").trim() || "No results saved for this class yet";
    toast.error(message);
    return false;
  }

  const blob = await response.blob();
  const zipName = fileNameFrom(response.headers.get("Content-Disposition"), "section-results.zip");
  triggerBlobDownload(blob, zipName.endsWith(".zip") ? zipName : `${zipName}.zip`);
  toast.success("Section results downloaded (zip)");
  return true;
}
