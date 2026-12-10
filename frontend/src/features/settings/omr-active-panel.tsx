"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { Loader2, RefreshCw, RotateCcw, ScanLine } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ActiveOmrScan } from "@/types/omr-active";
import { listActiveOmrScansAction, resetActiveOmrScanAction } from "./actions";

const ALL = "__all__";

function actorLabel(actor: ActiveOmrScan["actor"]) {
  if (actor === "school") return "School";
  if (actor === "teacher") return "Teacher";
  return "Admin";
}

function modeLabel(mode: ActiveOmrScan["mode"]) {
  if (mode === "pdf") return "PDF";
  if (mode === "camera") return "Camera";
  return "PDF + camera";
}

function statusLabel(status: ActiveOmrScan["status"]) {
  return status === "reading" ? "Reading PDF" : "Unsaved review";
}

export function OmrActivePanel() {
  const [scans, setScans] = useState<ActiveOmrScan[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [program, setProgram] = useState(ALL);
  const [testId, setTestId] = useState(ALL);
  const [classLevel, setClassLevel] = useState(ALL);

  function load() {
    startLoading(async () => {
      const result = await listActiveOmrScansAction();
      if (!result.ok) {
        setError(result.message);
        setScans([]);
        return;
      }
      setError(null);
      setScans(result.scans);
    });
  }

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 8_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const programs = useMemo(
    () =>
      [...new Set(scans.map((row) => row.program).filter(Boolean) as string[])].sort((a, b) =>
        a.localeCompare(b),
      ),
    [scans],
  );
  const tests = useMemo(
    () => [...new Set(scans.map((row) => row.testId).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [scans],
  );
  const classes = useMemo(
    () =>
      [...new Set(scans.map((row) => row.classLevel).filter((value): value is number => value != null))]
        .sort((a, b) => a - b),
    [scans],
  );

  const filtered = useMemo(
    () =>
      scans.filter((row) => {
        if (program !== ALL && (row.program ?? "") !== program) return false;
        if (testId !== ALL && row.testId !== testId) return false;
        if (classLevel !== ALL && String(row.classLevel ?? "") !== classLevel) return false;
        return true;
      }),
    [scans, program, testId, classLevel],
  );

  function resetScan(row: ActiveOmrScan) {
    setResettingId(row.id);
    startLoading(async () => {
      try {
        const result = await resetActiveOmrScanAction({
          ownerKey: row.ownerKey,
          testId: row.testId,
          classLevel: row.classLevel,
        });
        if (!result.ok) {
          toast.error(result.message);
          return;
        }
        toast.success(result.message);
        const next = await listActiveOmrScansAction();
        if (next.ok) {
          setError(null);
          setScans(next.scans);
        }
      } finally {
        setResettingId(null);
      }
    });
  }

  return (
    <section className="rounded-xl border border-brand-200 bg-white p-5 shadow-[0_4px_16px_-8px_rgb(25_28_95/0.12)]">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-brand-950">Active OMR scans</h2>
          <p className="mt-1 text-sm text-neutral-600">
            Who is scanning right now (school or teacher). Reset clears their live PDF/camera
            session only — saved sheets stay.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={loading} onClick={load} className="gap-1.5">
          {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          Refresh
        </Button>
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field>
          <FieldLabel>Program</FieldLabel>
          <Select value={program} onValueChange={(value) => setProgram(String(value ?? ALL))}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All programs</SelectItem>
              {programs.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel>Test ID</FieldLabel>
          <Select value={testId} onValueChange={(value) => setTestId(String(value ?? ALL))}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All tests</SelectItem>
              {tests.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel>Class</FieldLabel>
          <Select value={classLevel} onValueChange={(value) => setClassLevel(String(value ?? ALL))}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All classes</SelectItem>
              {classes.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  Class {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      {error ? <p className="mb-3 text-sm text-red-700">{error}</p> : null}

      {filtered.length === 0 ? (
        <p className="rounded-lg border border-dashed border-neutral-200 px-3 py-8 text-center text-sm text-neutral-500">
          {loading ? "Loading active scans…" : "No one is scanning right now."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-neutral-200">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-neutral-200 bg-neutral-50 text-[11px] font-semibold tracking-wider text-neutral-500 uppercase">
              <tr>
                <th className="px-3 py-2.5">Who</th>
                <th className="px-3 py-2.5">Program</th>
                <th className="px-3 py-2.5">Test</th>
                <th className="px-3 py-2.5">Class</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5 text-right"> </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => {
                const busy = resettingId === row.id;
                return (
                  <tr key={row.id} className="border-b border-neutral-100 last:border-0">
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-neutral-950">{row.who}</div>
                      <div className="text-xs text-neutral-500">
                        {[
                          actorLabel(row.actor),
                          row.schoolName && row.actor !== "school" ? row.schoolName : null,
                          modeLabel(row.mode),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-neutral-700">{row.program || "—"}</td>
                    <td className="px-3 py-2.5 font-medium tabular-nums text-neutral-900">
                      {row.testId}
                    </td>
                    <td className="px-3 py-2.5 text-neutral-700">
                      {row.classLevel != null ? `Class ${row.classLevel}` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-neutral-700">
                      <div className="inline-flex items-center gap-1.5">
                        <ScanLine className="size-3.5 text-brand-700" />
                        <span>
                          {statusLabel(row.status)}
                          {row.previewCount > 0 ? ` · ${row.previewCount} sheets` : ""}
                          {row.pageCount != null
                            ? ` · ${row.done ?? 0}/${row.pageCount} pages`
                            : ""}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy || loading}
                        onClick={() => resetScan(row)}
                        className="gap-1.5"
                      >
                        {busy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="size-3.5" />
                        )}
                        Reset
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
