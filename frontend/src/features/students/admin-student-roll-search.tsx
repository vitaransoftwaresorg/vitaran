"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import { findAdminStudentByRollAction } from "./admin-student-actions";

const SEARCH_DELAY_MS = 400;

type AdminStudentSearchMatch = {
  id: string;
  name: string;
  rollNo: string;
  classLevel: number;
  sectionName: string | null;
};

async function searchStudents(query: string, schoolId: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ q: query, school: schoolId });
  const response = await fetch(`/admin/schools/students/search?${params}`, {
    signal,
    cache: "no-store",
  });
  const body = (await response.json().catch(() => null)) as {
    matches?: AdminStudentSearchMatch[];
    message?: string;
  } | null;
  if (!response.ok || !body?.matches) {
    throw new Error(body?.message ?? "Could not search students");
  }
  return body.matches;
}

type AdminStudentRollSearchProps = {
  /** When set, search is limited to that school and also matches names. */
  schoolId?: string;
  className?: string;
};

type SearchResult = {
  key: string;
  matches: AdminStudentSearchMatch[];
  error?: string;
};

/** Top-of-page jump to a student: reg no across all schools, reg no or name inside one. */
export function AdminStudentRollSearch({ schoolId, className }: AdminStudentRollSearchProps) {
  const router = useRouter();
  const rootRef = useRef<HTMLFormElement>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [pending, startTransition] = useTransition();

  const value = schoolId ? query.trim() : query.replace(/\D/g, "").slice(0, 7);
  const key = `${schoolId ?? ""}:${value}`;
  const searchable = Boolean(schoolId) && value.length >= 2;
  const current = searchable && result?.key === key ? result : null;
  const matches = current?.matches ?? [];
  const showList = open && searchable;

  const cachedKey = result && !result.error ? result.key : null;

  useEffect(() => {
    if (!schoolId || !open || !searchable || cachedKey === key) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchStudents(value, schoolId, controller.signal).then(
        (found) => {
          if (controller.signal.aborted) return;
          setResult({ key, matches: found });
          setActive(0);
        },
        (reason: unknown) => {
          if (controller.signal.aborted) return;
          setResult({
            key,
            matches: [],
            error: reason instanceof Error ? reason.message : "Could not search students",
          });
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, searchable, cachedKey, value, schoolId, key]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  function openStudent(id: string) {
    setOpen(false);
    setError(null);
    router.push(`/admin/schools/students/${id}`);
  }

  function submit() {
    if (!schoolId && !/^\d{7}$/.test(value)) {
      setError("Enter the 7-digit registration number");
      return;
    }
    if (schoolId && !searchable) {
      setError("Enter a registration number or name");
      return;
    }
    setError(null);
    if (/^\d{7}$/.test(value) && !(showList && active > 0 && matches[active])) {
      startTransition(async () => {
        try {
          const found = await findAdminStudentByRollAction(value, schoolId);
          if (!found.ok) {
            setError(found.message);
            return;
          }
          openStudent(found.id);
        } catch {
          setError("Could not look up this registration number");
        }
      });
      return;
    }
    if (!schoolId) return;
    if (current && !current.error) {
      const pick = matches[active] ?? matches[0];
      if (pick) openStudent(pick.id);
      else setError(`No student matches “${value}”`);
      return;
    }
    if (pending) return;
    setOpen(false);
    startTransition(async () => {
      try {
        const found = await searchStudents(value, schoolId);
        setResult({ key, matches: found });
        setActive(0);
        if (found.length === 1) openStudent(found[0]!.id);
        else if (found.length === 0) setError(`No student matches “${value}”`);
        else setOpen(true);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Could not search students");
      }
    });
  }

  return (
    <form
      ref={rootRef}
      className={cn("relative flex w-fit max-w-full flex-col gap-1", className)}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex gap-2">
        <InputGroup
          className={cn(
            "h-9 shrink-0 bg-white",
            schoolId ? "w-48 sm:w-60" : "w-[9.6rem] sm:w-[10.24rem]",
          )}
        >
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            autoComplete="off"
            inputMode={schoolId ? "search" : "numeric"}
            maxLength={schoolId ? 120 : 7}
            value={schoolId ? query : value}
            placeholder={schoolId ? "Reg No or name" : "Reg No"}
            aria-label={
              schoolId ? "Search by registration number or name" : "Search by registration number"
            }
            aria-invalid={error ? true : undefined}
            onFocus={() => setOpen(true)}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setQuery(schoolId ? next : next.replace(/\D/g, "").slice(0, 7));
              setError(null);
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(false);
              if (!showList || matches.length === 0) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => (index + 1) % matches.length);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => (index - 1 + matches.length) % matches.length);
              }
            }}
          />
        </InputGroup>
        <Button type="submit" size="sm" className="h-9 shrink-0 gap-1.5" disabled={pending}>
          {pending ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
          Open
        </Button>
      </div>
      {error ? <p className="text-xs font-medium text-red-600">{error}</p> : null}
      {showList ? (
        <div className="absolute top-10 left-0 z-50 max-h-80 w-[min(22rem,85vw)] overflow-y-auto rounded-lg border border-neutral-200 bg-white shadow-lg">
          {!current ? (
            <p className="flex items-center gap-2 px-3 py-3 text-sm text-neutral-500">
              <Loader2 className="size-4 animate-spin" />
              Searching…
            </p>
          ) : matches.length === 0 ? (
            <p className="px-3 py-3 text-sm text-neutral-500">
              {current.error ?? `No student matches “${value}”`}
            </p>
          ) : (
            <ul className="divide-y divide-neutral-100">
              {matches.map((student, index) => (
                <li key={student.id}>
                  <button
                    type="button"
                    onClick={() => openStudent(student.id)}
                    onMouseEnter={() => setActive(index)}
                    className={cn(
                      "flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm",
                      index === active ? "bg-brand-50" : "hover:bg-neutral-50",
                    )}
                  >
                    <span className="font-medium text-neutral-950">
                      {student.name.trim() || "No name"}
                    </span>
                    <span className="text-xs text-neutral-600 tabular-nums">
                      {student.rollNo || "No reg no"} · Class {student.classLevel}
                      {student.sectionName ? `-${student.sectionName}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </form>
  );
}
