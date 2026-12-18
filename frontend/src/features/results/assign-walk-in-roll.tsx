"use client";

import { useMemo, useState, useTransition, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { matchesSearch } from "@/components/shared/table-search";
import { cn } from "@/lib/utils";
import type { Student } from "@/types/student";
import { assignWalkInResultAction } from "./actions";

export type AssignWalkInRollProps = {
  resultSetId: string;
  classLevel: number;
  sourceRoll: string;
  sourceName: string;
  sourceMatchIndex: number;
  /** Saved OMR on this name-saved row — assigned with the marks. */
  scanId?: string;
  /** Roster students in this class whose marks for this test are empty. */
  emptyTargets: Student[];
  /** Portal into an open dialog (View OMR) so this picker is not marked inert. */
  portalContainer?: RefObject<HTMLElement | null>;
  /** Called after marks move onto the chosen registration. */
  onAssigned?: () => void;
  className?: string;
};

export function AssignWalkInRollButton({
  resultSetId,
  classLevel,
  sourceRoll,
  sourceName,
  sourceMatchIndex,
  scanId,
  emptyTargets,
  portalContainer,
  onAssigned,
  className,
}: AssignWalkInRollProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [targetRoll, setTargetRoll] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const filtered = useMemo(() => {
    const q = query.trim();
    return emptyTargets.filter((student) =>
      matchesSearch(q, student.rollNo, student.name, student.sectionName ?? ""),
    );
  }, [emptyTargets, query]);

  const selected = emptyTargets.find((student) => student.rollNo === targetRoll);

  function openDialog() {
    setQuery("");
    setTargetRoll(null);
    setOpen(true);
  }

  function confirm() {
    if (!targetRoll) {
      toast.error("Pick a registration number with empty marks.");
      return;
    }
    startTransition(async () => {
      const result = await assignWalkInResultAction(resultSetId, classLevel, {
        sourceRoll,
        sourceName,
        sourceMatchIndex,
        targetRoll,
        ...(scanId ? { scanId } : {}),
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(`Assigned to ${result.targetRoll} · ${result.targetName}`);
      setOpen(false);
      setTargetRoll(null);
      setQuery("");
      onAssigned?.();
      router.refresh();
    });
  }

  if (emptyTargets.length === 0) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={cn("h-8 gap-1.5", className)}
        disabled
        title="No empty registration numbers in this class"
      >
        <Link2 className="size-3.5" />
        Assign
      </Button>
    );
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={cn("h-8 gap-1.5", className)}
        onClick={openDialog}
      >
        <Link2 className="size-3.5" />
        Assign
      </Button>

      <AlertDialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <AlertDialogContent
          className={cn("sm:max-w-md", portalContainer && "z-[80]")}
          container={portalContainer}
          overlayClassName={portalContainer ? "z-[80]" : undefined}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Assign registration number</AlertDialogTitle>
            <AlertDialogDescription>
              Move marks for{" "}
              <span className="font-medium text-foreground">
                {sourceName || "this name-saved row"}
              </span>
              {sourceRoll ? (
                <>
                  {" "}
                  (roll <span className="font-mono">{sourceRoll}</span>)
                </>
              ) : null}{" "}
              onto a registration that has no marks for this test. The saved OMR and
              rank card move with the marks, and the name-saved row is removed.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <Field>
            <FieldLabel>Search registration or name</FieldLabel>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-neutral-400" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder="Type reg no or name…"
                className="pl-8"
                autoFocus
                disabled={pending}
              />
            </div>
          </Field>

          <div className="max-h-56 overflow-y-auto rounded-lg border border-neutral-200">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-neutral-500">
                No empty registration matches “{query.trim()}”
              </p>
            ) : (
              <ul className="divide-y divide-neutral-100">
                {filtered.map((student) => {
                  const active = student.rollNo === targetRoll;
                  return (
                    <li key={student.id}>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => setTargetRoll(student.rollNo)}
                        className={cn(
                          "flex w-full flex-col items-start gap-0.5 px-3 py-2.5 text-left text-sm transition-colors",
                          active
                            ? "bg-brand-50 text-brand-950"
                            : "hover:bg-neutral-50 text-neutral-900",
                        )}
                      >
                        <span className="font-mono font-semibold tabular-nums">
                          {student.rollNo}
                        </span>
                        <span className="text-neutral-600">
                          {student.name}
                          {student.sectionName ? ` · ${student.sectionName}` : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {selected ? (
            <p className="text-xs text-neutral-600">
              Selected:{" "}
              <span className="font-mono font-semibold text-neutral-900">
                {selected.rollNo}
              </span>{" "}
              · {selected.name}
            </p>
          ) : null}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              disabled={pending || !targetRoll}
              onClick={confirm}
              className="gap-1.5"
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              Assign
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
