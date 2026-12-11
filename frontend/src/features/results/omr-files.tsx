"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Download, Eye, FileDown, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { ImageZoomPane } from "@/components/shared/image-zoom-pane";
import { Button } from "@/components/ui/button";
import { getOmScanAction } from "@/features/scan/actions";
import { keyHasMcq, ReadVsKeyTable } from "@/features/scan/read-vs-key-table";
import { cn } from "@/lib/utils";
import type { ScanPortal } from "@/services/scans";
import type { ClassScan, OmScan } from "@/types/scan";
import { formatMarks } from "@/types/scan";
import { RESULTS_PATH } from "./constants";

/* eslint-disable @next/next/no-img-element -- authenticated proxy route, not a static asset */

type OmrKind = "preview" | "raw";

const KIND_LABEL: Record<OmrKind, string> = { preview: "Evaluated", raw: "Original" };

function omrSubjectLabel(scan: ClassScan) {
  const name = scan.studentName?.trim();
  return name ? `${name} · ${scan.rollNo}` : scan.rollNo;
}

/** Scale the answer key and response block to fit — measure at 100% first so nothing is clipped. */
function FitFixed({ children }: { children: ReactNode }) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;

    const update = () => {
      // Measure at full size, then scale down so the table is never clipped.
      const previous = inner.style.transform;
      inner.style.transform = "none";
      const width = outer.clientWidth;
      const height = outer.clientHeight;
      const naturalWidth = Math.max(inner.scrollWidth, inner.offsetWidth);
      const naturalHeight = Math.max(inner.scrollHeight, inner.offsetHeight);
      inner.style.transform = previous;
      if (!width || !height || !naturalWidth || !naturalHeight) return;
      const next = Math.min(1, width / naturalWidth, height / naturalHeight);
      setScale(Number.isFinite(next) && next > 0 ? next : 1);
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [children]);

  return (
    <div ref={outerRef} className="relative h-full min-h-0 w-full overflow-hidden">
      <div
        ref={innerRef}
        className="absolute top-0 left-0 w-full origin-top-left"
        style={{ transform: `scale(${scale})` }}
      >
        {children}
      </div>
    </div>
  );
}

function portalFromBasePath(basePath: string): ScanPortal {
  if (basePath.startsWith("/school")) return "school";
  if (basePath.startsWith("/teacher")) return "teacher";
  return "admin";
}

function pct(part: number, whole: number) {
  if (!whole) return "0.00%";
  return `${((part / whole) * 100).toFixed(2)}%`;
}

/** Correct / Wrong / Blank cards — same feel as the OMR viewer stats strip. */
function OmrStatCards({
  correct,
  partial,
  wrong,
  blank,
}: {
  correct: number;
  partial: number | null;
  wrong: number;
  blank: number;
}) {
  const total = correct + (partial ?? 0) + wrong + blank;
  const cards = [
    { label: "Correct", value: correct, tone: "emerald" as const },
    ...(partial != null
      ? [{ label: "Partial", value: partial, tone: "yellow" as const }]
      : []),
    { label: "Wrong", value: wrong, tone: "red" as const },
    { label: "Blank", value: blank, tone: "neutral" as const },
  ];
  const toneClass = {
    emerald: "border-emerald-100 bg-emerald-50 text-emerald-800",
    yellow: "border-yellow-100 bg-yellow-50 text-yellow-800",
    red: "border-red-100 bg-red-50 text-red-800",
    neutral: "border-neutral-200 bg-neutral-50 text-neutral-700",
  } as const;
  return (
    <dl
      className={cn(
        "grid shrink-0 gap-2 border-b border-neutral-100 p-3 text-center text-sm",
        cards.length === 4 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3",
      )}
    >
      {cards.map((card) => (
        <div
          key={card.label}
          className={cn("rounded-xl border px-2 py-2", toneClass[card.tone])}
        >
          <dt className="text-[11px] font-medium opacity-80">{card.label}</dt>
          <dd className="text-lg font-bold tabular-nums">{card.value}</dd>
          <dd className="text-[10px] font-semibold tabular-nums opacity-70">{pct(card.value, total)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function omrImageHref(scanId: string, kind: OmrKind, download = false, basePath = RESULTS_PATH) {
  return `${basePath}/omr/${encodeURIComponent(scanId)}?kind=${kind}${download ? "&download=1" : ""}`;
}

/** View / download buttons for one student's saved OMR (results, student profile — not review). */
export function OmrCell({
  scan,
  basePath = RESULTS_PATH,
  viewOnly = false,
}: {
  scan: ClassScan | undefined;
  /** The portal's results section. */
  basePath?: string;
  /** Profile tables: one View OMR control (dialog still has evaluated + original). */
  viewOnly?: boolean;
}) {
  const [kind, setKind] = useState<OmrKind>("preview");
  const [open, setOpen] = useState(false);
  /** Mobile: one pane at a time — side-by-side grid leaves Answer key at 0 height. */
  const [mobilePane, setMobilePane] = useState<"omr" | "key">("omr");
  const [detail, setDetail] = useState<OmScan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Below `lg`: default OMR zoom 75%; desktop stays at 50%. */
  const [mobileView, setMobileView] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)");
    const sync = () => setMobileView(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!open || !scan) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void getOmScanAction(portalFromBasePath(basePath), scan.id).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) {
        setDetail(null);
        setError(result.message);
        return;
      }
      setDetail(result.scan);
    });
    return () => {
      cancelled = true;
    };
  }, [open, scan, basePath]);

  if (!scan) return <span className="text-neutral-300">—</span>;

  const showPartial = keyHasMcq(detail?.keyTypeRanges);

  return (
    <div className="flex items-center justify-center gap-1">
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setKind("preview");
            setMobilePane("omr");
          } else {
            setDetail(null);
            setError(null);
          }
        }}
      >
        <Dialog.Trigger
          title="View OMR"
          className={
            viewOnly
              ? "inline-flex h-8 items-center gap-1.5 rounded-md border border-brand-200 bg-white px-2.5 text-xs font-semibold text-brand-900 hover:bg-brand-50"
              : "inline-flex size-8 items-center justify-center rounded-md text-brand-900 hover:bg-brand-50"
          }
        >
          <Eye className="size-4" />
          {viewOnly ? "View OMR" : null}
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-[60] bg-black/70 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
          <Dialog.Popup className="fixed inset-2 z-[60] flex h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-none flex-col rounded-xl bg-white shadow-2xl outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 sm:inset-3 sm:h-[calc(100dvh-1.5rem)] sm:w-[calc(100vw-1.5rem)]">
            <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 px-4 py-2.5">
              <Dialog.Title className="min-w-0 flex-1 truncate text-sm font-semibold text-neutral-900">
                {omrSubjectLabel(scan)}
                {detail ? (
                  <span className="ml-2 font-normal text-neutral-500 tabular-nums">
                    {formatMarks(detail.total)}/{formatMarks(detail.maxTotal)}
                  </span>
                ) : null}
              </Dialog.Title>
              <div className="flex rounded-lg border border-neutral-200 p-0.5">
                {(["preview", "raw"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setKind(option)}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs font-semibold",
                      kind === option ? "bg-brand-900 text-white" : "text-neutral-600 hover:bg-neutral-100",
                    )}
                  >
                    {KIND_LABEL[option]}
                  </button>
                ))}
              </div>
              <a
                href={omrImageHref(scan.id, kind, true, basePath)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-neutral-200 px-2.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50"
              >
                <Download className="size-3.5" />
                Download
              </a>
              <Dialog.Close
                aria-label="Close"
                className="inline-flex size-8 items-center justify-center rounded-full text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900"
              >
                <X className="size-4" />
              </Dialog.Close>
            </header>
            {/* Mobile: switch panes — stacked grid hid Answer key under a zero-height aside. */}
            <div className="flex shrink-0 gap-1 border-b border-neutral-200 p-2 lg:hidden">
              {(
                [
                  { id: "omr" as const, label: "OMR sheet" },
                  { id: "key" as const, label: "Answer key" },
                ] as const
              ).map((pane) => (
                <button
                  key={pane.id}
                  type="button"
                  onClick={() => setMobilePane(pane.id)}
                  className={cn(
                    "flex-1 rounded-lg px-3 py-2 text-xs font-semibold",
                    mobilePane === pane.id
                      ? "bg-brand-900 text-white"
                      : "bg-neutral-100 text-neutral-700",
                  )}
                >
                  {pane.label}
                </button>
              ))}
            </div>
            <div className="grid min-h-0 flex-1 gap-3 overflow-hidden p-3 lg:grid-cols-2">
              {/* OMR sheet — zoom/scroll only here; answer key and response stays fixed on the right. */}
              <ImageZoomPane
                className={cn(
                  "rounded-xl border border-neutral-200 bg-neutral-50",
                  mobilePane !== "omr" && "hidden lg:flex",
                )}
                toolbarLeft={`${KIND_LABEL[kind]} OMR`}
                resetKey={`${kind}-${mobileView ? "m" : "d"}`}
                align="start"
                defaultZoom={mobileView ? 0.75 : 0.5}
              >
                <img
                  key={kind}
                  src={omrImageHref(scan.id, kind, false, basePath)}
                  alt={`${KIND_LABEL[kind]} OMR · ${omrSubjectLabel(scan)}`}
                  className="mx-auto block h-auto w-full object-contain"
                  draggable={false}
                />
              </ImageZoomPane>
              <aside
                className={cn(
                  "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white",
                  mobilePane !== "key" && "hidden lg:flex",
                )}
              >
                {loading ? (
                  <div className="flex flex-1 items-center justify-center text-neutral-500">
                    <Loader2 className="size-5 animate-spin" />
                  </div>
                ) : error ? (
                  <p className="m-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    {error}
                  </p>
                ) : detail ? (
                  <>
                    <OmrStatCards
                      correct={detail.correct}
                      partial={showPartial ? (detail.partial ?? 0) : null}
                      wrong={detail.wrong}
                      blank={detail.blank}
                    />
                    {/* Fit the full answer key + response table — no sideways / drag scroll. */}
                    <div className="min-h-0 flex-1 overflow-hidden p-2 sm:p-3">
                      <FitFixed>
                        <ReadVsKeyTable
                          answers={detail.answers ?? {}}
                          keyAnswers={detail.keyAnswers}
                          keyTypeRanges={detail.keyTypeRanges}
                          ranges={detail.subjectScores}
                          className="[&_[data-table-scroll]]:overflow-visible"
                        />
                      </FitFixed>
                    </div>
                  </>
                ) : null}
              </aside>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      {viewOnly ? null : (
        <a
          href={omrImageHref(scan.id, "preview", true, basePath)}
          title="Download evaluated OMR"
          className="inline-flex size-8 items-center justify-center rounded-md text-brand-900 hover:bg-brand-50"
        >
          <Download className="size-4" />
        </a>
      )}
    </div>
  );
}

type ClassOmrPath = {
  schoolId: string;
  testNumber: number;
  classLevel: number;
  program?: string;
};

type ClassOmrManifest = {
  folderName: string;
  files: Array<{ id: string; fileName: string }>;
};

function classOmrManifestHref(path: ClassOmrPath, kind: OmrKind, basePath: string) {
  const query = new URLSearchParams({
    school: path.schoolId,
    test: String(path.testNumber),
    class: String(path.classLevel),
    kind,
  });
  if (path.program) query.set("program", path.program);
  return `${basePath}/omr/class?${query}`;
}

function omrPdfHref(scanId: string, kind: OmrKind, basePath: string) {
  return `${basePath}/omr/${encodeURIComponent(scanId)}/pdf?kind=${kind}&download=1`;
}

/** File System Access API — not in all TS DOM libs yet. */
type FsDirectoryHandle = {
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<FsDirectoryHandle>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: BufferSource) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
};

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: {
    mode?: "read" | "readwrite";
  }) => Promise<FsDirectoryHandle>;
};

async function writeOmrPdfsToDirectory(
  dir: FsDirectoryHandle,
  folderName: string,
  files: ClassOmrManifest["files"],
  kind: OmrKind,
  basePath: string,
) {
  const folder = await dir.getDirectoryHandle(folderName, { create: true });
  let done = 0;
  for (const file of files) {
    const response = await fetch(omrPdfHref(file.id, kind, basePath));
    if (!response.ok) {
      throw new Error(`Could not download ${file.fileName}`);
    }
    const data = await response.arrayBuffer();
    const handle = await folder.getFileHandle(file.fileName, { create: true });
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
    done += 1;
    if (files.length > 3 && done % 5 === 0) {
      toast.loading("Saving scanned OMRs…", { id: "omr-folder" });
    }
  }
  return folderName;
}

/**
 * Save one evaluated OMR PDF per student into a real folder the user picks
 * (Chrome/Edge File System Access — not a zip).
 */
export async function downloadClassOmrFolder(
  path: ClassOmrPath,
  options?: { kind?: OmrKind; basePath?: string },
) {
  const kind = options?.kind ?? "preview";
  const basePath = options?.basePath ?? RESULTS_PATH;
  const win = window as DirectoryPickerWindow;

  if (typeof win.showDirectoryPicker !== "function") {
    toast.error("Folder download needs Chrome or Edge — zip downloads are disabled.");
    return false;
  }

  let dir: FsDirectoryHandle;
  try {
    dir = await win.showDirectoryPicker({ mode: "readwrite" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return false;
    toast.error("Could not open a folder to save into");
    return false;
  }

  toast.loading("Preparing scanned OMRs…", { id: "omr-folder" });
  try {
    const manifestRes = await fetch(classOmrManifestHref(path, kind, basePath));
    const body = (await manifestRes.json().catch(() => null)) as
      | (ClassOmrManifest & { message?: string })
      | null;
    if (!manifestRes.ok || !body?.folderName || !Array.isArray(body.files)) {
      throw new Error(body?.message || "No OMR sheets saved for this class yet");
    }
    if (!body.files.length) throw new Error("No OMR sheets saved for this class yet");

    const folderName = await writeOmrPdfsToDirectory(dir, body.folderName, body.files, kind, basePath);
    toast.success(`Saved scanned OMRs in “${folderName}”`, { id: "omr-folder" });
    return true;
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "Could not save OMR folder", {
      id: "omr-folder",
    });
    return false;
  }
}

/** Whole class — one evaluated OMR PDF per student into a picked folder (not a zip). */
export function ClassOmrDownload({
  path,
  count,
  basePath = RESULTS_PATH,
}: {
  path: ClassOmrPath;
  count: number;
  basePath?: string;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-9 shrink-0 rounded-lg"
      disabled={count === 0 || busy}
      title={
        count === 0
          ? "No OMR sheets saved for this class yet"
          : "Save scanned OMRs as PDFs in a folder"
      }
      onClick={() => {
        setBusy(true);
        void downloadClassOmrFolder(path, { basePath }).finally(() => setBusy(false));
      }}
    >
      {busy ? <Loader2 className="size-4 animate-spin" /> : <FileDown className="size-4" />}
      <span className="hidden sm:inline">Download OMR PDF</span>
      <span className="sm:hidden">OMR PDF</span>
    </Button>
  );
}
