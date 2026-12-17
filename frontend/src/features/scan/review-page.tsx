"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Loader2,
  Table2,
} from "lucide-react";
import { toast } from "sonner";
import { useRegisterInPageBack } from "@/components/layout/in-page-back";
import { ImageZoomPane } from "@/components/shared/image-zoom-pane";
import { Button } from "@/components/ui/button";
import { subjectLabel } from "@/features/schools/constants";
import { cn } from "@/lib/utils";
import { commitScanAction } from "./actions";
import { fetchOriginalSheetDirect, fetchPreviewSheetDirect } from "./client-upload";
import { keyHasMcq, ReadVsKeyTable } from "./read-vs-key-table";
import { getOmrUploadAuthAction } from "./upload-auth";
import {
  clearScanBatch,
  getPdfJob,
  getScanBatch,
  removeScanBatchAt,
  subscribeScanBatch,
} from "./batch-store";
import { useIsPhone } from "./use-is-phone";
import type { ScanPortal } from "@/services/scans";
import { formatMarks, scoredWithLabel } from "@/types/scan";

const BASE: Record<ScanPortal, string> = {
  admin: "/admin/omr-scan",
  school: "/school/omr-scan",
  teacher: "/teacher/omr-scan",
};

export function ScanReviewPage({ portal }: { portal: ScanPortal }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const base = BASE[portal];
  const phone = useIsPhone();
  const [batch, setBatch] = useState(() => getScanBatch());
  const [pdfJob, setPdfJob] = useState(() => getPdfJob());
  const [saving, startSaving] = useTransition();
  const [showKeyTable, setShowKeyTable] = useState(false);

  useEffect(
    () =>
      subscribeScanBatch(() => {
        setBatch(getScanBatch());
        setPdfJob(getPdfJob());
      }),
    [],
  );

  const raw = Number(searchParams.get("i") ?? "0");
  const index = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
  const active = batch[index] ?? batch[0] ?? null;
  const scan = active?.scan ?? null;
  const resolvedIndex = active ? Math.min(index, batch.length - 1) : 0;

  useEffect(() => {
    if (!batch.length) {
      router.replace(base);
      return;
    }
    if (index >= batch.length) {
      router.replace(`${base}/review?i=${batch.length - 1}`);
    }
  }, [batch, index, router, base]);

  // New sheet → collapse key/response again.
  useEffect(() => {
    setShowKeyTable(false);
  }, [active?.previewId]);

  // A PDF still being read can have one sheet so far; it is still a batch.
  const single = batch.length === 1 && !pdfJob;

  /** Keep Test ID session; discard this unsaved sheet and return to camera. */
  const goBackToScan = useCallback(() => {
    if (single) clearScanBatch();
    router.push(base);
  }, [router, base, single]);
  useRegisterInPageBack(goBackToScan);

  const goTo = useCallback(
    (next: number) => {
      if (next < 0 || next >= batch.length) return;
      router.replace(`${base}/review?i=${next}`, { scroll: false });
    },
    [batch.length, router, base],
  );

  // Left / right arrow keys move between sheets too (not while typing in a field).
  useEffect(() => {
    if (single) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true]") || saving) return;
      if (event.key === "ArrowLeft") goTo(resolvedIndex - 1);
      if (event.key === "ArrowRight") goTo(resolvedIndex + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [single, saving, goTo, resolvedIndex]);

  function saveOne() {
    if (!active) return;
    startSaving(async () => {
      const result = await commitScanAction(portal, active.previewId);
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(
        `Saved ${result.scan.student.name} · ${formatMarks(result.scan.total)}/${formatMarks(result.scan.maxTotal)}`,
      );
      const remaining = removeScanBatchAt(resolvedIndex);
      router.refresh();
      if (!remaining.length) {
        // Back to camera with the same Test ID + pattern — ready for the next sheet.
        router.push(base);
        return;
      }
      const nextIndex = Math.min(resolvedIndex, remaining.length - 1);
      router.replace(`${base}/review?i=${nextIndex}`);
    });
  }

  if (!scan) {
    return (
      <div className="rounded-2xl border border-dashed border-neutral-300 bg-white p-8 text-center text-sm text-neutral-500">
        No sheet to review.{" "}
        <Link href={base} className="font-semibold text-brand-800 underline-offset-2 hover:underline">
          Back to OMR Scan
        </Link>
      </div>
    );
  }

  // Partial credit only for MCQ-typed ranges on the answer key.
  const showPartial = keyHasMcq(scan.keyTypeRanges);
  const compact = phone === true;

  const actions = (
    <div className={cn("flex flex-wrap gap-2", compact && "w-full flex-col")}>
      <Button
        type="button"
        onClick={saveOne}
        disabled={saving}
        className={cn(compact && "h-11 w-full")}
      >
        {saving ? <Loader2 className="animate-spin" /> : <Check />}
        {compact ? "Save & scan next" : "Save this sheet"}
      </Button>
      {single ? (
        <Button
          type="button"
          variant="outline"
          onClick={goBackToScan}
          disabled={saving}
          className={cn(compact && "h-11 w-full")}
        >
          {compact ? <ArrowLeft /> : <Camera />}
          {compact ? "Back without saving" : "Back to list"}
        </Button>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-9"
            aria-label="Previous sheet"
            disabled={saving || resolvedIndex === 0}
            onClick={() => goTo(resolvedIndex - 1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-9"
            aria-label="Next sheet"
            disabled={saving || resolvedIndex >= batch.length - 1}
            onClick={() => goTo(resolvedIndex + 1)}
          >
            <ChevronRight />
          </Button>
          <span className="self-center text-sm text-neutral-600 tabular-nums">
            Sheet {resolvedIndex + 1} of {batch.length}
          </span>
        </div>
      )}
    </div>
  );

  return (
    <div className={cn(compact ? "space-y-3" : "space-y-4")}>
      <section className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm">
        <header
          className={cn(
            "flex items-start justify-between gap-3 border-b border-neutral-100",
            compact ? "px-3 py-3" : "flex-wrap px-5 py-4",
          )}
        >
          <div className="min-w-0 flex-1">
            {!compact ? (
              <p className="text-xs font-semibold tracking-wider text-brand-700 uppercase">
                Check then save
              </p>
            ) : null}
            <h1
              className={cn(
                "truncate font-bold text-neutral-950",
                compact ? "text-lg" : "mt-1 text-2xl",
              )}
            >
              {scan.student.name}
            </h1>
            <p
              className={cn(
                "font-semibold text-neutral-800",
                compact ? "mt-0.5 text-xs leading-snug" : "mt-1 text-sm",
              )}
            >
              Reg {scan.student.rollNo}
              {" · "}
              Class {scan.student.classLevel}-{scan.student.sectionName?.trim() || "A"}
              {" · "}
              Test {scan.testNumber}
            </p>
            {!compact ? (
              <p className="mt-0.5 text-sm text-neutral-600">
                {scan.student.programName} · Test ID {scan.testId} · {scan.student.schoolName}
                {scoredWithLabel(scan) ? ` · ${scoredWithLabel(scan)}` : ""}
                {scan.examDate ? ` · ${scan.examDate}` : ""}
              </p>
            ) : (
              <p className="mt-0.5 truncate text-[11px] text-neutral-500">
                {scan.student.schoolName} · ID {scan.testId}
              </p>
            )}
          </div>
          <div className="shrink-0 text-right">
            <p className="text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
              Score
            </p>
            <p
              className={cn(
                "font-bold tabular-nums text-brand-900",
                compact ? "text-2xl" : "text-4xl",
              )}
            >
              {formatMarks(scan.total)}
              <span
                className={cn(
                  "font-semibold text-neutral-500",
                  compact ? "text-sm" : "text-lg",
                )}
              >
                /{formatMarks(scan.maxTotal)}
              </span>
            </p>
          </div>
        </header>

        <div
          className={cn(
            compact
              ? "space-y-3 p-3"
              : "grid gap-4 p-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]",
          )}
        >
          {active ? (
            <SheetImage
              key={active.previewId}
              portal={portal}
              previewId={active.previewId}
              marked={scan.sheetImage}
              pageScroll={compact}
            />
          ) : null}

          <div className={cn(compact ? "space-y-3" : "space-y-4")}>
            <dl
              className={cn(
                "grid grid-cols-2 gap-1.5 text-center sm:grid-cols-3",
                showPartial && "sm:grid-cols-4",
                compact ? "text-xs" : "gap-2 text-sm",
              )}
            >
              <Stat label="Correct" value={scan.correct} compact={compact} />
              {showPartial ? (
                <Stat label="Partial" value={scan.partial ?? 0} compact={compact} />
              ) : null}
              <Stat label="Wrong" value={scan.wrong} compact={compact} />
              <Stat label="Un-attempted" value={scan.blank} compact={compact} />
            </dl>

            <ul
              className={cn(
                "divide-y divide-neutral-100 rounded-xl border border-neutral-200",
                compact && "rounded-lg",
              )}
            >
              {scan.subjectScores.map((row) => (
                <li
                  key={`${row.subject}-${row.from}`}
                  className={cn(compact ? "px-3 py-2" : "px-4 py-2.5")}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className={cn("font-semibold", compact ? "text-xs" : "text-sm")}>
                      {subjectLabel(row.subject)}
                    </p>
                    <p
                      className={cn(
                        "font-bold tabular-nums",
                        compact ? "text-xs" : "text-sm",
                      )}
                    >
                      {formatMarks(row.total)}/{formatMarks(row.maxTotal)}
                    </p>
                  </div>
                  {!compact ? (
                    <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] font-semibold tabular-nums">
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">
                        Correct {row.correct}
                      </span>
                      {showPartial ? (
                        <span className="rounded bg-yellow-50 px-1.5 py-0.5 text-yellow-800">
                          Partial {row.partial ?? 0}
                        </span>
                      ) : null}
                      <span className="rounded bg-red-50 px-1.5 py-0.5 text-red-700">
                        Wrong {row.wrong}
                      </span>
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-neutral-600">
                        Un-attempted {row.blank}
                      </span>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>

            <div className="space-y-2">
              <Button
                type="button"
                variant="outline"
                size={compact ? "default" : "sm"}
                className={cn(compact && "h-10 w-full")}
                aria-expanded={showKeyTable}
                onClick={() => setShowKeyTable((open) => !open)}
              >
                <Table2 />
                {showKeyTable ? "Hide key & response" : "Show key & response"}
                {showKeyTable ? <ChevronUp /> : <ChevronDown />}
              </Button>
              {showKeyTable ? (
                <ReadVsKeyTable
                  answers={scan.answers ?? {}}
                  keyAnswers={scan.keyAnswers}
                  keyTypeRanges={scan.keyTypeRanges}
                  ranges={scan.subjectScores}
                />
              ) : null}
            </div>

            <FlagGroups flags={scan.flags} compact={compact} />
            {!compact ? actions : null}
          </div>
        </div>

        {compact ? (
          <div className="sticky bottom-0 border-t border-neutral-100 bg-white/95 px-3 py-3 backdrop-blur-sm">
            {actions}
          </div>
        ) : null}
      </section>
    </div>
  );
}

/** Original uploads fetched once per sheet; kept while the batch is open. */
const originals = new Map<string, string>();

/**
 * Marked sheet or original upload.
 * `pageScroll` (mobile): fixed 100% width image — no separate pan/zoom; scrolls with the page.
 */
function SheetImage({
  portal,
  previewId,
  marked,
  pageScroll = false,
}: {
  portal: ScanPortal;
  previewId: string;
  marked?: string;
  pageScroll?: boolean;
}) {
  const [view, setView] = useState<"marked" | "original">("marked");
  const [markedUrl, setMarkedUrl] = useState(marked ?? null);
  const [original, setOriginal] = useState(() => originals.get(previewId) ?? null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (marked) {
      setMarkedUrl(marked);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const auth = await getOmrUploadAuthAction(portal);
        if (!auth.ok || cancelled) return;
        const url = await fetchPreviewSheetDirect(auth.previewsUrl, auth.token, previewId, "preview");
        if (!cancelled) setMarkedUrl(url);
      } catch {
        // Placeholder stays until user retries via Original/Evaluated.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [portal, previewId, marked]);

  async function showOriginal() {
    setView("original");
    if (original) return;
    setLoading(true);
    try {
      const auth = await getOmrUploadAuthAction(portal);
      if (!auth.ok) throw new Error(auth.message);
      const url = await fetchOriginalSheetDirect(auth.previewsUrl, auth.token, previewId);
      originals.set(previewId, url);
      setOriginal(url);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load the original OMR.");
      setView("marked");
    } finally {
      setLoading(false);
    }
  }

  const src = view === "original" ? original : markedUrl;
  const tab = (active: boolean) =>
    cn(
      "rounded-md px-3 py-1 text-xs font-semibold transition-colors",
      active ? "bg-white text-neutral-950 shadow-sm" : "text-neutral-500 hover:text-neutral-800",
    );

  const image = src ? (
    // eslint-disable-next-line @next/next/no-img-element -- blob / data URL from scan API
    <img
      src={src}
      alt={view === "original" ? "Original OMR sheet" : "Evaluated OMR sheet"}
      className="mx-auto block h-auto w-full object-contain"
      draggable={false}
    />
  ) : null;

  return (
    <div
      className={cn(
        "overflow-hidden border border-neutral-200 bg-neutral-50",
        pageScroll ? "rounded-lg" : "rounded-xl",
      )}
    >
      <div className="flex justify-center border-b border-neutral-200 bg-white px-2 py-1.5">
        <div className="inline-flex rounded-lg bg-neutral-200/70 p-0.5">
          <button type="button" className={tab(view === "marked")} onClick={() => setView("marked")}>
            Evaluated
          </button>
          <button type="button" className={tab(view === "original")} onClick={() => void showOriginal()}>
            Original
          </button>
        </div>
      </div>
      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-brand-700" />
        </div>
      ) : src ? (
        pageScroll ? (
          // Fixed 100% width — moves only with the webpage (no pinch/pan pane).
          <div className="bg-white p-1">{image}</div>
        ) : (
          <ImageZoomPane
            className="h-[min(80vh,48rem)]"
            toolbarLeft={view === "original" ? "Original OMR" : "Evaluated OMR"}
            resetKey={`${previewId}:${view}`}
            align="start"
          >
            {image}
          </ImageZoomPane>
        )
      ) : (
        <p className="p-8 text-center text-sm text-neutral-500">No sheet image</p>
      )}
    </div>
  );
}

function FlagGroups({
  flags,
  compact = false,
}: {
  flags: Array<{ question: number; reason: string }>;
  compact?: boolean;
}) {
  const faint = flags.filter((flag) => flag.reason.startsWith("Faint mark"));
  const multi = flags.filter((flag) => flag.reason.startsWith("More than one"));
  const blank = flags.filter((flag) => flag.reason === "Un-attempted");
  const other = flags.filter(
    (flag) => !faint.includes(flag) && !multi.includes(flag) && !blank.includes(flag),
  );
  if (!flags.length) return null;
  const box = compact ? "rounded-lg px-3 py-2 text-xs" : "rounded-xl px-4 py-3 text-sm";
  return (
    <div className="space-y-2">
      {faint.length > 0 ? (
        <div className={cn(box, "border border-orange-300 bg-orange-50 text-orange-900")}>
          <p className="font-semibold">Faint marks — check on the sheet ({faint.length})</p>
          <p className="mt-1">
            {faint
              .map((flag) =>
                flag.reason
                  .replace("Faint mark on ", `Q${flag.question} `)
                  .replace(" — please check", ""),
              )
              .join(", ")}
          </p>
        </div>
      ) : null}
      {multi.length > 0 ? (
        <div className={cn(box, "border border-red-200 bg-red-50 text-red-900")}>
          <p className="font-semibold">More than one option filled ({multi.length})</p>
          <p className="mt-1">{multi.map((flag) => `Q${flag.question}`).join(", ")}</p>
        </div>
      ) : null}
      {blank.length > 0 ? (
        <div className={cn(box, "border border-amber-200 bg-amber-50 text-amber-900")}>
          <p className="font-semibold">Un-attempted ({blank.length})</p>
          <p className="mt-1">{blank.map((flag) => `Q${flag.question}`).join(", ")}</p>
        </div>
      ) : null}
      {other.length > 0 ? (
        <div className={cn(box, "border border-neutral-200 bg-neutral-50 text-neutral-800")}>
          <p className="font-semibold">Needs review ({other.length})</p>
          <p className="mt-1">
            {other.map((flag) => `Q${flag.question}: ${flag.reason}`).join(", ")}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function Stat({
  label,
  value,
  compact = false,
}: {
  label: string;
  value: number;
  compact?: boolean;
}) {
  return (
    <div className={cn("rounded-xl bg-neutral-50", compact ? "rounded-lg px-2 py-1.5" : "px-3 py-2")}>
      <dt className={cn("text-neutral-500", compact ? "text-[10px]" : "text-xs")}>{label}</dt>
      <dd className={cn("font-bold tabular-nums", compact ? "text-base" : "text-lg")}>{value}</dd>
    </div>
  );
}
