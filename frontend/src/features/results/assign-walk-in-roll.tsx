"use client";

import { useEffect, useMemo, useState, useTransition, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2, Search, UserPlus } from "lucide-react";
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
import {
  listOmrWalkInSectionsAction,
  type OmrWalkInSection,
} from "@/features/scan/omr-student-actions";
import { isUnnamedStudent, rollInput, ROLL_LENGTH } from "@/features/scan/roll-helpers";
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
  /** Whole class roster for this program — tells "already has marks" apart from "not in class". */
  classStudents?: Student[];
  /** Admin only: a reg not on the roster can be enrolled here (reg + name), then assigned. */
  canAddStudent?: boolean;
  /** School + program of this result — section list for a new student. */
  schoolId?: string;
  programCode?: string;
  /** Portal into an open dialog (View OMR) so this picker is not marked inert. */
  portalContainer?: RefObject<HTMLElement | null>;
  /** Called after marks move onto the chosen registration. */
  onAssigned?: () => void;
  className?: string;
};

/**
 * Inside View OMR: type the reg seen on the sheet, or search the class by name / reg, and assign.
 * A registration-only student gets the name too (prefilled from the name-saved row).
 * Admin only: a reg that is not on the roster can be enrolled as a new student here.
 */
export function AssignByRegBar({
  resultSetId,
  classLevel,
  sourceRoll,
  sourceName,
  sourceMatchIndex,
  scanId,
  emptyTargets,
  classStudents = [],
  canAddStudent = false,
  schoolId,
  programCode,
  onAssigned,
}: Omit<AssignWalkInRollProps, "portalContainer" | "className">) {
  const router = useRouter();
  const ownRoll = rollInput(sourceRoll).length === ROLL_LENGTH ? rollInput(sourceRoll) : "";
  const [query, setQuery] = useState(ownRoll);
  const [name, setName] = useState(() => (isUnnamedStudent(sourceName) ? "" : sourceName));
  const [sectionState, setSectionState] = useState<{
    key: string;
    sections: OmrWalkInSection[];
    sectionId: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  const text = query.trim();
  const roll = /^\d+$/.test(text) ? rollInput(text) : "";
  const complete = roll.length === ROLL_LENGTH;
  // This row's own registration: nothing moves — only a missing name can be filled in.
  const self = complete && roll === ownRoll;
  const selfStudent = self ? classStudents.find((student) => student.rollNo === roll) : undefined;
  const selfUnnamed = selfStudent != null && isUnnamedStudent(selfStudent.name);
  const target =
    complete && !self ? emptyTargets.find((student) => student.rollNo === roll) : undefined;
  const occupied =
    complete && !self && !target
      ? classStudents.find((student) => student.rollNo === roll)
      : undefined;
  const unnamed = target != null && isUnnamedStudent(target.name);
  const newStudent = canAddStudent && complete && !self && !target && !occupied;
  const suggestions =
    !complete && text.length >= 2
      ? emptyTargets
          .filter((student) =>
            matchesSearch(text, student.rollNo, student.name, student.sectionName ?? ""),
          )
          .slice(0, 6)
      : [];

  const sectionKey =
    newStudent && schoolId && programCode ? `${schoolId}:${classLevel}:${programCode}` : null;
  const sections =
    sectionKey && sectionState?.key === sectionKey ? sectionState.sections : [];
  const sectionId = sections.length > 0 ? (sectionState?.sectionId ?? "") : "";

  useEffect(() => {
    if (!sectionKey || !schoolId || !programCode) return;
    let cancelled = false;
    void listOmrWalkInSectionsAction("admin", schoolId, classLevel, programCode).then((result) => {
      if (cancelled) return;
      const list = result.ok ? result.sections : [];
      const sectionA = list.find((row) => row.name.trim().toUpperCase() === "A");
      setSectionState({ key: sectionKey, sections: list, sectionId: sectionA?.id ?? list[0]?.id ?? "" });
    });
    return () => {
      cancelled = true;
    };
  }, [sectionKey, schoolId, classLevel, programCode]);

  const typedName = name.trim();
  const canConfirm =
    Boolean(target) || ((newStudent || selfUnnamed) && typedName.length >= 2);

  function confirm() {
    if (!canConfirm) return;
    startTransition(async () => {
      const result = await assignWalkInResultAction(resultSetId, classLevel, {
        sourceRoll,
        sourceName,
        sourceMatchIndex,
        targetRoll: roll,
        ...((unnamed || selfUnnamed) && typedName.length >= 2 ? { targetName: typedName } : {}),
        ...(newStudent
          ? { newStudent: { name: typedName, ...(sectionId ? { sectionId } : {}) } }
          : {}),
        ...(scanId ? { scanId } : {}),
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(
        self
          ? `Saved name · ${result.targetName} (${result.targetRoll})`
          : newStudent
            ? `Added ${result.targetName} (${result.targetRoll}) and assigned`
            : `Assigned to ${result.targetRoll} · ${result.targetName}`,
      );
      setQuery("");
      onAssigned?.();
      router.refresh();
    });
  }

  return (
    <div className="shrink-0 border-b border-amber-200 bg-amber-50/70 px-4 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-amber-950">Reg no / name</span>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-neutral-400" />
          <Input
            autoComplete="off"
            maxLength={60}
            value={query}
            disabled={pending}
            placeholder="Reg no or name"
            aria-label="Registration number or name"
            className="h-8 w-44 bg-white pl-7 text-xs"
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        {unnamed || newStudent || selfUnnamed ? (
          <Input
            autoComplete="off"
            maxLength={120}
            value={name}
            disabled={pending}
            placeholder={newStudent || selfUnnamed ? "Student name" : "Student name (optional)"}
            aria-label="Student name"
            className="h-8 w-52 bg-white text-xs"
            onChange={(event) => setName(event.currentTarget.value)}
          />
        ) : null}
        {newStudent && sections.length > 0 ? (
          <select
            value={sectionId}
            disabled={pending}
            aria-label="Section"
            className="h-8 rounded-md border border-neutral-200 bg-white px-1.5 text-xs font-medium"
            onChange={(event) => {
              const id = event.currentTarget.value;
              setSectionState((current) => (current ? { ...current, sectionId: id } : current));
            }}
          >
            {sections.map((row) => (
              <option key={row.id} value={row.id}>
                Section {row.name}
              </option>
            ))}
          </select>
        ) : null}
        <Button
          type="button"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          disabled={pending || !canConfirm}
          onClick={confirm}
        >
          {pending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : newStudent ? (
            <UserPlus className="size-3.5" />
          ) : (
            <Link2 className="size-3.5" />
          )}
          {self ? "Save name" : newStudent ? "Add student & assign" : "Assign"}
        </Button>
        <span className="min-w-0 truncate text-[11px] text-amber-900/80">
          {self
            ? selfUnnamed
              ? `${roll} has no name — type it from the OMR and Save name. Type another reg to move these marks.`
              : `This row's registration${selfStudent ? ` (${selfStudent.name})` : ""} — type another reg to move these marks`
            : !text
            ? "Type the reg no seen on the OMR, or search the class by name"
            : !complete
              ? suggestions.length > 0
                ? "Pick a student below"
                : /^\d+$/.test(text)
                  ? "Registration number is 7 digits"
                  : "No student without marks matches this name"
              : target
                ? unnamed
                  ? `${target.rollNo} has no name yet — enter it from the OMR (optional)`
                  : `${target.name}${target.sectionName ? ` · ${target.sectionName}` : ""}`
                : occupied
                  ? `${roll} (${isUnnamedStudent(occupied.name) ? "no name" : occupied.name}) already has marks for this test`
                  : newStudent
                    ? `${roll} is a new student — enter the name to add them to this class`
                    : `${roll} is not in this class / program`}
        </span>
      </div>
      {suggestions.length > 0 ? (
        <ul className="mt-1.5 flex flex-wrap gap-1.5">
          {suggestions.map((student) => (
            <li key={student.id}>
              <button
                type="button"
                disabled={pending}
                onClick={() => setQuery(student.rollNo)}
                className="rounded-md border border-amber-200 bg-white px-2 py-1 text-left text-xs hover:bg-amber-100"
              >
                <span className="font-mono font-semibold tabular-nums">{student.rollNo}</span>
                <span className="ml-1.5 text-neutral-600">
                  {isUnnamedStudent(student.name) ? "No name yet" : student.name}
                  {student.sectionName ? ` · ${student.sectionName}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function AssignWalkInRollButton({
  resultSetId,
  classLevel,
  sourceRoll,
  sourceName,
  sourceMatchIndex,
  scanId,
  emptyTargets,
  classStudents = [],
  portalContainer,
  onAssigned,
  className,
}: AssignWalkInRollProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [targetRoll, setTargetRoll] = useState<string | null>(null);
  const [selfName, setSelfName] = useState("");
  const [pending, startTransition] = useTransition();
  // Row already on a registration whose student has no name — name it here (marks stay).
  const ownRoll = rollInput(sourceRoll).length === ROLL_LENGTH ? rollInput(sourceRoll) : "";
  const ownStudent = ownRoll
    ? classStudents.find((student) => student.rollNo === ownRoll)
    : undefined;
  const ownUnnamed = ownStudent != null && isUnnamedStudent(ownStudent.name);

  function saveOwnName() {
    const typed = selfName.trim();
    if (typed.length < 2) {
      toast.error("Enter the student name");
      return;
    }
    startTransition(async () => {
      const result = await assignWalkInResultAction(resultSetId, classLevel, {
        sourceRoll,
        sourceName,
        sourceMatchIndex,
        targetRoll: ownRoll,
        targetName: typed,
        ...(scanId ? { scanId } : {}),
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(`Saved name · ${result.targetName} (${result.targetRoll})`);
      setOpen(false);
      setSelfName("");
      onAssigned?.();
      router.refresh();
    });
  }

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

  if (emptyTargets.length === 0 && !ownUnnamed) {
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

          {ownUnnamed ? (
            <Field>
              <FieldLabel>
                Name for <span className="font-mono">{ownRoll}</span> (read it off the OMR)
              </FieldLabel>
              <div className="flex gap-2">
                <Input
                  value={selfName}
                  onChange={(event) => setSelfName(event.currentTarget.value)}
                  placeholder="Student name"
                  maxLength={120}
                  disabled={pending}
                  autoFocus
                />
                <Button
                  type="button"
                  disabled={pending || selfName.trim().length < 2}
                  onClick={saveOwnName}
                  className="shrink-0 gap-1.5"
                >
                  {pending ? <Loader2 className="size-4 animate-spin" /> : null}
                  Save name
                </Button>
              </div>
              <p className="text-xs text-neutral-500">
                Marks stay on {ownRoll}. Or pick another registration below to move them.
              </p>
            </Field>
          ) : null}

          <Field>
            <FieldLabel>Search registration or name</FieldLabel>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-neutral-400" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder="Type reg no or name…"
                className="pl-8"
                autoFocus={!ownUnnamed}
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
