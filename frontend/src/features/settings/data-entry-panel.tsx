"use client";

import { useState, useTransition, type ReactNode } from "react";
import {
  Award,
  ClipboardCheck,
  Download,
  GraduationCap,
  Loader2,
  RefreshCw,
  School,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { downloadReportPdf } from "@/features/students/report-download";
import type { DataEntryCount, DataEntryProgress, DataEntryRange } from "@/types/data-entry";
import { getDataEntryProgressAction } from "./actions";

const COLORS = {
  schools: "#3b3f8f",
  students: "#7c3aed",
  results: "#c026d3",
} as const;

function parseDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

function shiftDay(day: string, delta: number) {
  return new Date(parseDay(day).getTime() + delta * 86_400_000).toISOString().slice(0, 10);
}

function formatDay(day: string, withYear = true) {
  return parseDay(day).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: withYear ? "numeric" : undefined,
    timeZone: "UTC",
  });
}

function rangeLabel(range: NonNullable<DataEntryProgress["range"]>) {
  if (range.from && range.to) {
    return range.from === range.to
      ? formatDay(range.from)
      : `${formatDay(range.from, false)} – ${formatDay(range.to)}`;
  }
  if (range.from) return `From ${formatDay(range.from)}`;
  return `Until ${formatDay(range.to!)}`;
}

function percent(value: number, of: number) {
  if (of <= 0) return 0;
  return Math.min(100, Math.round((value / of) * 100));
}

function Delta({ today, yesterday }: { today: number; yesterday: number }) {
  const diff = today - yesterday;
  if (diff === 0) return null;
  const up = diff > 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 text-[11px] font-semibold",
        up ? "text-emerald-600" : "text-red-600",
      )}
    >
      {up ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
      {up ? "+" : ""}
      {diff} vs yesterday
    </span>
  );
}

function Mini({
  label,
  value,
  highlight,
}: {
  label: string;
  value: number;
  highlight?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-lg px-2.5 py-1.5 text-center",
        highlight ? "bg-brand-800 text-white" : "bg-brand-50 text-brand-950",
      )}
    >
      <p className="text-base leading-tight font-bold tabular-nums">{value}</p>
      <p
        className={cn(
          "text-[10px] font-medium tracking-wide uppercase",
          highlight ? "text-white/70" : "text-neutral-500",
        )}
      >
        {label}
      </p>
    </div>
  );
}

function KpiCard({
  icon,
  label,
  hint,
  counts,
  totalSchools,
  color,
  showRange,
  pending,
}: {
  icon: ReactNode;
  label: string;
  hint: string;
  counts: DataEntryCount;
  totalSchools: number;
  color: string;
  showRange: boolean;
  /** Schools still waiting on this step. */
  pending?: number;
}) {
  const pct = percent(counts.total, totalSchools);
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-brand-200 bg-white p-4 shadow-[0_4px_16px_-8px_rgb(25_28_95/0.12)]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-wider text-neutral-500 uppercase">
            {label}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">{hint}</p>
        </div>
        <span
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-white"
          style={{ backgroundColor: color }}
        >
          {icon}
        </span>
      </div>

      <div className="flex items-end justify-between gap-2">
        <p className="text-3xl leading-none font-bold text-brand-950 tabular-nums">
          {counts.total}
          <span className="ml-1 text-sm font-medium text-neutral-400">/ {totalSchools}</span>
        </p>
        <span className="text-sm font-semibold tabular-nums" style={{ color }}>
          {pct}%
        </span>
      </div>

      <div className="h-1.5 overflow-hidden rounded-full bg-brand-100">
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{ width: `${pct}%`, backgroundColor: color }}
        />
      </div>

      <div className={cn("grid gap-2", showRange ? "grid-cols-3" : "grid-cols-2")}>
        <Mini label="Today" value={counts.today} />
        <Mini label="Yesterday" value={counts.yesterday} />
        {showRange ? <Mini label="Selected" value={counts.range ?? 0} highlight /> : null}
      </div>
      <Delta today={counts.today} yesterday={counts.yesterday} />
      {pending !== undefined ? (
        <p className="flex items-center justify-between rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-100">
          <span>Pending</span>
          <span className="tabular-nums">
            {pending} {pending === 1 ? "school" : "schools"}
          </span>
        </p>
      ) : null}
    </div>
  );
}

type Preset = { key: string; label: string; range: (today: string, yesterday: string) => DataEntryRange };

const PRESETS: Preset[] = [
  { key: "today", label: "Today", range: (today) => ({ from: today, to: today }) },
  {
    key: "yesterday",
    label: "Yesterday",
    range: (_today, yesterday) => ({ from: yesterday, to: yesterday }),
  },
  { key: "7", label: "Last 7 days", range: (today) => ({ from: shiftDay(today, -6), to: today }) },
  {
    key: "30",
    label: "Last 30 days",
    range: (today) => ({ from: shiftDay(today, -29), to: today }),
  },
  { key: "all", label: "All time", range: () => ({}) },
];

function PendingDownloadButton({
  count,
  label,
  onDownload,
}: {
  count: number;
  label: string;
  onDownload: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy || count === 0}
      onClick={async () => {
        setBusy(true);
        try {
          await onDownload();
        } catch {
          toast.error("Could not create the download. Try again.");
        } finally {
          setBusy(false);
        }
      }}
      className="gap-1.5"
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
      {label}
    </Button>
  );
}

type PendingRow = { code: string; name: string; tags: string[] };

function PendingSection({
  title,
  total,
  rows,
  tagLabel,
  tagTone,
  kind,
}: {
  title: string;
  total: number;
  rows: PendingRow[];
  /** Small label before the class chips, e.g. "Missing". */
  tagLabel?: string;
  tagTone: "red" | "neutral";
  kind: "students" | "results";
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-brand-200 bg-white shadow-[0_4px_16px_-8px_rgb(25_28_95/0.12)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-100 px-5 py-3.5">
        <h3 className="text-sm font-bold text-brand-950">
          {title} · {total} {total === 1 ? "school" : "schools"}
        </h3>
        <PendingDownloadButton
          count={rows.length}
          label="Download PDF"
          onDownload={async () => {
            await downloadReportPdf(
              `/admin/settings/pending-pdf?kind=${kind}&download=1`,
              `${kind}-pending-schools.pdf`,
            );
          }}
        />
      </header>
      <ul className="max-h-80 divide-y divide-brand-100 overflow-y-auto">
        {rows.map((row) => (
          <li
            key={row.code}
            className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5"
          >
            <p className="min-w-0 text-sm">
              <span className="font-semibold text-neutral-900">{row.code}</span>
              <span className="ml-2 text-neutral-500">{row.name}</span>
            </p>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
              {tagLabel ? <span className="text-neutral-500">{tagLabel}</span> : null}
              {row.tags.map((tag) => (
                <span
                  key={tag}
                  className={cn(
                    "rounded-md px-2 py-0.5 ring-1",
                    tagTone === "red"
                      ? "bg-red-50 text-red-700 ring-red-100"
                      : "bg-brand-50 text-brand-800 ring-brand-100",
                  )}
                >
                  {tag}
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function DataEntryPanel({ initial }: { initial: DataEntryProgress }) {
  const [progress, setProgress] = useState<DataEntryProgress>(initial);
  const [activePreset, setActivePreset] = useState<string>("all");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function load(range: DataEntryRange, preset: string) {
    setError(null);
    startTransition(async () => {
      const result = await getDataEntryProgressAction(range);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setProgress(result.progress);
      setActivePreset(preset);
    });
  }

  const showRange = Boolean(progress.range);
  const { totalSchools } = progress;
  const topRow = progress.results.at(-1);
  const firstResults = progress.results[0]?.counts ?? {
    today: 0,
    yesterday: 0,
    range: null,
    total: 0,
  };
  const chartData = progress.daily.map((day) => ({
    ...day,
    label: formatDay(day.date, false),
  }));
  const chartTitle = progress.range
    ? `Daily activity · ${rangeLabel(progress.range)}`
    : "Daily activity · last 14 days";

  return (
    <div className={cn("space-y-5 transition-opacity", pending && "opacity-70")}>
      {/* Header + filters */}
      <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-[0_4px_16px_-8px_rgb(25_28_95/0.12)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-brand-950">Data entry analytics</h2>
            <p className="mt-1 max-w-2xl text-sm text-neutral-600">
              Track how many schools the data entry team has taken through each step. Counts are
              schools that reached the step on that day (India time).
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() =>
              load(
                { from: progress.range?.from ?? undefined, to: progress.range?.to ?? undefined },
                activePreset,
              )
            }
            className="gap-1.5"
          >
            {pending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Refresh
          </Button>
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              disabled={pending}
              onClick={() => load(preset.range(progress.today, progress.yesterday), preset.key)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-semibold transition-colors disabled:opacity-60",
                activePreset === preset.key
                  ? "border-brand-800 bg-brand-800 text-white"
                  : "border-brand-200 bg-white text-brand-800 hover:bg-brand-50",
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {error ? <FieldError className="mt-3">{error}</FieldError> : null}
      </section>

      {/* KPI cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          icon={<School className="size-4.5" />}
          label="Schools added"
          hint="Schools created"
          counts={progress.schoolsAdded}
          totalSchools={totalSchools}
          color={COLORS.schools}
          showRange={showRange}
        />
        <KpiCard
          icon={<GraduationCap className="size-4.5" />}
          label="Students added"
          hint="Every enrolled class has 1+ student"
          counts={progress.studentsAdded}
          totalSchools={totalSchools}
          color={COLORS.students}
          showRange={showRange}
          pending={progress.studentGapsTotal}
        />
        <KpiCard
          icon={<ClipboardCheck className="size-4.5" />}
          label="Results added"
          hint="Students in all classes + 1 test uploaded"
          counts={firstResults}
          totalSchools={totalSchools}
          color={COLORS.results}
          showRange={showRange}
          pending={progress.resultGapsTotal}
        />
        <KpiCard
          icon={<Award className="size-4.5" />}
          label={`Top test · ${progress.topTest || 0}`}
          hint={
            progress.topTest
              ? `Schools with ${progress.topTest} tests uploaded`
              : "No results uploaded yet"
          }
          counts={
            topRow?.counts ?? { today: 0, yesterday: 0, range: showRange ? 0 : null, total: 0 }
          }
          totalSchools={totalSchools}
          color="#0f766e"
          showRange={showRange}
        />
      </div>

      {/* Trend chart */}
      <section className="overflow-hidden rounded-xl border border-brand-200 bg-white shadow-[0_4px_16px_-8px_rgb(25_28_95/0.12)]">
        <header className="border-b border-brand-100 px-5 py-3.5">
          <h3 className="text-sm font-bold text-brand-950">{chartTitle}</h3>
          <p className="text-xs text-neutral-500">
            Schools added, schools with all classes filled, and schools that uploaded their first
            test results.
          </p>
        </header>
        <div className="h-72 px-2 pt-4 pb-2 sm:h-80 sm:px-4">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 16, left: -16, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#ebebf3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: "#525584", fontSize: 11 }}
                axisLine={{ stroke: "#d6d7e5" }}
                tickLine={false}
                interval="preserveStartEnd"
                minTickGap={16}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: "#525584", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                contentStyle={{ borderRadius: 10, borderColor: "#d6d7e5", fontSize: 12 }}
                labelStyle={{ fontWeight: 700, color: "#0a0c2e" }}
              />
              <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
              <Line
                type="monotone"
                name="Schools added"
                dataKey="schools"
                stroke={COLORS.schools}
                strokeWidth={2.5}
                dot={chartData.length <= 31 ? { r: 3, strokeWidth: 2, fill: "#fff" } : false}
                activeDot={{ r: 5 }}
              />
              <Line
                type="monotone"
                name="Students added"
                dataKey="students"
                stroke={COLORS.students}
                strokeWidth={2.5}
                dot={chartData.length <= 31 ? { r: 3, strokeWidth: 2, fill: "#fff" } : false}
                activeDot={{ r: 5 }}
              />
              <Line
                type="monotone"
                name="Results added"
                dataKey="results"
                stroke={COLORS.results}
                strokeWidth={2.5}
                dot={chartData.length <= 31 ? { r: 3, strokeWidth: 2, fill: "#fff" } : false}
                activeDot={{ r: 5 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </section>

      {/* Results funnel */}
      <section className="overflow-hidden rounded-xl border border-brand-200 bg-white shadow-[0_4px_16px_-8px_rgb(25_28_95/0.12)]">
        <header className="flex items-center justify-between gap-2 border-b border-brand-100 px-5 py-3">
          <div>
            <h3 className="text-sm font-bold text-brand-950">Results progress by test</h3>
            <p className="text-xs text-neutral-500">
              Schools with results for at least N tests · top test {progress.topTest || 0}
            </p>
          </div>
        </header>

        <ul className="divide-y divide-brand-100">
          {progress.results.map((row) => {
            const pct = percent(row.counts.total, totalSchools);
            const isTop = row.tests === progress.topTest;
            return (
              <li
                key={row.tests}
                className="grid items-center gap-x-4 gap-y-2 px-5 py-3 md:grid-cols-[8.5rem_minmax(0,1fr)_auto]"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "inline-flex size-7 items-center justify-center rounded-full text-xs font-bold",
                      isTop ? "bg-teal-700 text-white" : "bg-brand-100 text-brand-800",
                    )}
                  >
                    {row.tests}
                  </span>
                  <p className="text-sm font-semibold text-neutral-900">
                    Up to {row.tests} {row.tests === 1 ? "test" : "tests"}
                    {isTop ? (
                      <span className="ml-1.5 rounded bg-teal-100 px-1 py-px text-[9px] font-bold tracking-wide text-teal-700 uppercase">
                        Top
                      </span>
                    ) : null}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-brand-100">
                    <div
                      className={cn(
                        "h-full rounded-full transition-all duration-500",
                        isTop ? "bg-teal-600" : "bg-linear-to-r from-brand-600 to-accent-violet",
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="w-20 shrink-0 text-right text-sm tabular-nums">
                    <b className="text-lg text-brand-950">{row.counts.total}</b>
                    <span className="ml-1 text-xs text-neutral-400">{pct}%</span>
                  </p>
                </div>

                <p className="text-xs text-neutral-500 tabular-nums">
                  Today <b className="text-sm text-brand-950">{row.counts.today}</b>
                  <span className="mx-2 text-neutral-300">·</span>
                  Yesterday <b className="text-sm text-brand-950">{row.counts.yesterday}</b>
                  {showRange ? (
                    <>
                      <span className="mx-2 text-neutral-300">·</span>
                      Selected <b className="text-sm text-brand-800">{row.counts.range ?? 0}</b>
                    </>
                  ) : null}
                </p>
              </li>
            );
          })}
        </ul>
      </section>

      {progress.studentGapsTotal > 0 ? (
        <PendingSection
          title="Students pending"
          total={progress.studentGapsTotal}
          rows={progress.studentGaps.map((gap) => ({
            code: gap.code,
            name: gap.name,
            tags: gap.missingClasses.map((level) => `Class ${level}`),
          }))}
          tagLabel="Missing"
          tagTone="red"
          kind="students"
        />
      ) : null}

      {progress.resultGapsTotal > 0 ? (
        <PendingSection
          title="Results pending"
          total={progress.resultGapsTotal}
          rows={progress.resultGaps.map((gap) => ({
            code: gap.code,
            name: gap.name,
            tags: gap.classes.map((level) => `Class ${level}`),
          }))}
          tagTone="neutral"
          kind="results"
        />
      ) : null}
    </div>
  );
}
