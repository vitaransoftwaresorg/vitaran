"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ScanPortal } from "@/services/scans";
import { majorityWalkInFromBatch } from "./batch-store";
import {
  listOmrWalkInSectionsAction,
  lookupOmrStudentByRollAction,
  type OmrStudentMatch,
  type OmrWalkInSection,
} from "./omr-student-actions";
import {
  canRecoverRoll,
  isAmbiguousRollError,
  isDuplicateRollError,
  isNoStudentRollError,
  isSharedBlankRoll,
  isStudentMismatchError,
  isUnnamedStudent,
  normalizeRollNo,
  ROLL_LENGTH,
  rollInput,
} from "./roll-helpers";

type OmrRollRecoveryProps = {
  portal: ScanPortal;
  message: string;
  busy?: boolean;
  schoolId?: string;
  /** Unique id when several recovery forms are on the page (one per duplicate sheet). */
  inputId?: string;
  /** Matches already known from the scan error (same reg at multiple schools). */
  initialMatches?: OmrStudentMatch[];
  initialRollNo?: string;
  /** Prefill name when editing a ready sheet / walk-in. */
  initialStudentName?: string;
  /**
   * Ready-sheet edit: always show the form; keep class from the sheet;
   * allow empty reg + name; section dropdown when that class has sections.
   */
  editMode?: boolean;
  /** Prefer this school/class/program over the batch majority (ready-sheet edit). */
  placementHint?: { schoolId?: string; classLevel?: number; programCode?: string };
  onSaveWithRoll: (
    rollNo: string,
    schoolId?: string,
    studentName?: string,
    sectionId?: string,
    placement?: { classLevel?: number; programCode?: string },
  ) => void | Promise<void>;
};

function matchLabel(student: OmrStudentMatch) {
  const classLabel = `Class ${student.classLevel}${
    student.sectionName ? `-${student.sectionName}` : ""
  }`;
  const program = student.programName ? ` · ${student.programName}` : "";
  const name = isUnnamedStudent(student.name) ? "No name yet" : student.name;
  return `${name} · ${classLabel}${program} · ${student.schoolName}`;
}

function pickDefaultSectionId(sections: OmrWalkInSection[]) {
  const namedA = sections.find((row) => row.name.trim().toUpperCase() === "A");
  return namedA?.id ?? sections[0]?.id ?? "";
}

/** Manual registration when bubbles could not be read, a duplicate roll was found, or editing a ready sheet. */
export function OmrRollRecovery({
  portal,
  message,
  busy = false,
  schoolId,
  inputId = "omr-recovery-roll",
  initialMatches = [],
  initialRollNo = "",
  initialStudentName = "",
  editMode = false,
  placementHint,
  onSaveWithRoll,
}: OmrRollRecoveryProps) {
  const recoverable = editMode || canRecoverRoll(message);
  const duplicate = !editMode && isDuplicateRollError(message);
  const mismatch = !editMode && isStudentMismatchError(message);
  const noStudent = !editMode && isNoStudentRollError(message);
  // Duplicate / mismatch: clear so they type the correct reg. Unknown student: keep the failed roll.
  const clearSeed = duplicate || mismatch;
  const duplicateRoll =
    message.match(/duplicate registration number\s+(\d+)/i)?.[1] ??
    (initialRollNo.trim() ? rollInput(initialRollNo) : "");
  const noStudentRoll =
    message.match(/no student with registration number\s+(\d+)/i)?.[1] ?? "";
  const ambiguous = isAmbiguousRollError(message) || initialMatches.length > 1;
  const seedRoll = clearSeed
    ? ""
    : noStudent
      ? noStudentRoll || initialRollNo
      : initialRollNo;
  const seedName = isUnnamedStudent(initialStudentName) ? "" : initialStudentName.trim();
  const seedDigits = rollInput(seedRoll);
  const seedSelectedId =
    !clearSeed && initialMatches.length === 1 ? initialMatches[0]!.id : null;
  const initialKey = `${seedRoll}:${seedName}:${initialMatches.map((row) => row.id).join(",")}`;
  const resetKey = `${message}|${initialKey}|${clearSeed}|${editMode}`;

  // Keep server-provided duplicates until the examiner changes the typed roll.
  const serverListed = (roll: string) =>
    initialMatches.length > 1 &&
    rollInput(initialRollNo) === roll &&
    initialMatches.every((row) => rollInput(row.rollNo) === roll);
  // Blank / all-zeros are shared — skip roster lookup; examiner enters a name to add.
  const needsLookup = (roll: string) =>
    roll.length === ROLL_LENGTH && !isSharedBlankRoll(roll) && !serverListed(roll);

  const [rollNo, setRollNo] = useState(seedDigits);
  const [studentName, setStudentName] = useState(seedName);
  const [matches, setMatches] = useState<OmrStudentMatch[]>(clearSeed ? [] : initialMatches);
  const [selectedId, setSelectedId] = useState<string | null>(seedSelectedId);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(() => needsLookup(seedDigits));
  const [sectionState, setSectionState] = useState<{
    key: string;
    sections: OmrWalkInSection[];
    sectionId: string;
  } | null>(null);

  // New scan error / seed list → start over (adjust state during render, not in an effect).
  const [seenResetKey, setSeenResetKey] = useState(resetKey);
  if (seenResetKey !== resetKey) {
    setSeenResetKey(resetKey);
    setRollNo(seedDigits);
    setStudentName(seedName);
    setMatches(clearSeed ? [] : initialMatches);
    setSelectedId(seedSelectedId);
    setLookupError(null);
    setLookingUp(needsLookup(seedDigits));
  }

  function changeRoll(value: string) {
    const roll = rollInput(value);
    setRollNo(roll);
    if (needsLookup(roll)) {
      setLookingUp(true);
      setLookupError(null);
      return;
    }
    setLookingUp(false);
    if (serverListed(roll)) {
      setMatches(initialMatches);
      setLookupError(null);
    } else if (isSharedBlankRoll(roll) || initialMatches.length === 0) {
      setMatches([]);
      setSelectedId(null);
      setLookupError(null);
    }
  }

  useEffect(() => {
    const roll = rollInput(rollNo);
    if (!needsLookup(roll)) return;
    let live = true;
    const timer = setTimeout(() => {
      void lookupOmrStudentByRollAction(portal, roll, schoolId).then((result) => {
        if (!live) return;
        setLookingUp(false);
        if (result.ok) {
          setMatches(result.students);
          setSelectedId(result.students.length === 1 ? result.students[0]!.id : null);
          setLookupError(null);
          setStudentName("");
        } else {
          setMatches([]);
          setSelectedId(null);
          setLookupError(result.message);
        }
      });
    }, 280);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialMatches / needsLookup via initialKey
  }, [rollNo, portal, schoolId, initialKey]);

  const rollDigits = rollInput(rollNo);
  const blankOrZero = isSharedBlankRoll(rollDigits);
  const rollComplete = rollDigits.length === ROLL_LENGTH;
  const selected = matches.find((row) => row.id === selectedId) ?? null;
  const unknownRoll =
    rollComplete &&
    !blankOrZero &&
    !lookingUp &&
    matches.length === 0 &&
    Boolean(lookupError && /no student/i.test(lookupError));
  const walkIn = blankOrZero || unknownRoll || noStudent || (editMode && blankOrZero);
  const nameReady = studentName.trim().length >= 2;
  const walkInEntry = walkIn && !selected && matches.length <= 1;
  const rosterPick =
    selected ?? (matches.length === 1 && rollComplete && !blankOrZero ? matches[0]! : null);
  // Registration on the roster but saved without a name — let the examiner read it off the OMR.
  const unnamedPick =
    portal !== "teacher" && rosterPick && isUnnamedStudent(rosterPick.name) ? rosterPick : null;
  const showNameField = walkInEntry || unnamedPick != null;
  const canSave =
    Boolean(selected) ||
    (matches.length === 1 && rollComplete && !lookingUp && !lookupError && !blankOrZero) ||
    (walkInEntry && nameReady && (blankOrZero || rollComplete));

  const batchPlace = majorityWalkInFromBatch();
  const walkInSchoolId =
    schoolId?.trim() ||
    placementHint?.schoolId?.trim() ||
    selected?.schoolId ||
    batchPlace.schoolId ||
    "";
  const walkInClass = placementHint?.classLevel ?? batchPlace.classLevel;
  const walkInProgram = placementHint?.programCode ?? batchPlace.programCode;

  // Only show a section dropdown when this school+class+program actually has sections.
  const sectionKey =
    walkInEntry && walkInSchoolId && walkInClass && walkInProgram
      ? `${walkInSchoolId}:${walkInClass}:${walkInProgram}`
      : null;
  const sections =
    sectionKey && sectionState?.key === sectionKey ? sectionState.sections : [];
  const sectionId = sections.length > 0 ? (sectionState?.sectionId ?? "") : "";
  const setSectionId = (id: string) =>
    setSectionState((current) => (current ? { ...current, sectionId: id } : current));

  useEffect(() => {
    if (!sectionKey || !walkInSchoolId || !walkInClass || !walkInProgram) return;
    let cancelled = false;
    void listOmrWalkInSectionsAction(portal, walkInSchoolId, walkInClass, walkInProgram).then(
      (result) => {
        if (cancelled) return;
        const list = result.ok ? result.sections : [];
        setSectionState({ key: sectionKey, sections: list, sectionId: pickDefaultSectionId(list) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sectionKey, walkInSchoolId, walkInClass, walkInProgram, portal]);

  if (!recoverable) return null;

  async function save() {
    const pick = selected ?? (matches.length === 1 && !blankOrZero ? matches[0]! : null);
    if (pick) {
      const name = studentName.trim();
      // Name is optional here; when given it is saved on the registration-only student.
      await onSaveWithRoll(
        pick.rollNo,
        pick.schoolId,
        portal !== "teacher" && isUnnamedStudent(pick.name) && name.length >= 2 ? name : undefined,
      );
      return;
    }
    if (walkInEntry) {
      const name = studentName.trim();
      if (name.length < 2) {
        toast.error("Enter the student name");
        return;
      }
      if (!blankOrZero && rollDigits.length !== ROLL_LENGTH) {
        toast.error("Enter the 7-digit registration number, or leave it empty with a name");
        return;
      }
      await onSaveWithRoll(
        normalizeRollNo(rollDigits),
        walkInSchoolId || schoolId,
        name,
        sections.length > 0 ? sectionId || undefined : undefined,
        {
          classLevel: walkInClass,
          programCode: walkInProgram,
        },
      );
      return;
    }
    if (matches.length > 1) {
      toast.error(`Pick one of the ${matches.length} students with this registration`);
      return;
    }
    toast.error(lookupError || "No student found");
  }

  const prompt = editMode
    ? "Edit registration number"
    : ambiguous
      ? `Same reg at ${matches.length || "several"} schools — pick or enter another`
      : duplicate
        ? duplicateRoll
          ? `Duplicate ${duplicateRoll} — enter correct reg`
          : "Duplicate — enter correct reg"
        : mismatch
          ? "Wrong student — enter correct reg"
          : walkIn
            ? "Enter student name"
            : "Enter registration number";

  return (
    <div className={cn("min-w-0 space-y-1", editMode ? "text-emerald-950" : "text-amber-950")}>
      <div className="flex w-full min-w-0 flex-nowrap items-center gap-1.5">
        <label htmlFor={inputId} className="sr-only">
          {prompt}
        </label>
        <Input
          id={inputId}
          inputMode="numeric"
          autoComplete="off"
          maxLength={ROLL_LENGTH}
          value={rollNo}
          disabled={busy}
          placeholder="Search reg no"
          aria-label={prompt}
          className={cn(
            "h-7 w-[7.5rem] shrink-0 rounded-md border bg-white px-2 text-xs tracking-widest tabular-nums",
            editMode ? "border-emerald-300" : "border-amber-200",
          )}
          onChange={(event) => changeRoll(event.currentTarget.value)}
        />
        {showNameField ? (
          <Input
            id={`${inputId}-name`}
            autoComplete="off"
            maxLength={120}
            value={studentName}
            disabled={busy}
            placeholder="Student name"
            aria-label="Student name"
            className={cn(
              "h-7 min-w-0 flex-1 rounded-md border bg-white px-2 text-xs",
              editMode ? "border-emerald-300" : "border-amber-200",
            )}
            onChange={(event) => setStudentName(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              }
            }}
          />
        ) : null}
        {editMode && walkInClass ? (
          <span
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-emerald-200 bg-emerald-50 px-1.5 text-[11px] font-medium text-emerald-900"
            title="Class stays the same"
          >
            Class {walkInClass}
          </span>
        ) : null}
        {walkInEntry && sections.length > 0 ? (
          <select
            id={`${inputId}-section`}
            value={sectionId}
            disabled={busy}
            aria-label="Section"
            className={cn(
              "h-7 w-12 shrink-0 rounded-md border bg-white px-1 text-xs font-medium",
              editMode
                ? "border-emerald-300 text-emerald-950"
                : "border-amber-200 text-amber-950",
            )}
            onChange={(event) => setSectionId(event.currentTarget.value)}
          >
            {sections.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        ) : null}
        <Button
          type="button"
          size="sm"
          className="h-7 shrink-0 px-2.5 text-xs"
          disabled={busy || !canSave || lookingUp}
          onClick={() => void save()}
        >
          {busy || lookingUp ? <Loader2 className="size-3 animate-spin" /> : null}
          Confirm
        </Button>
      </div>
      {lookingUp && rollComplete && !blankOrZero ? (
        <p className="text-[11px] text-amber-900/60">Looking up…</p>
      ) : matches.length > 1 && !blankOrZero ? (
        <ul className="max-h-28 space-y-0.5 overflow-y-auto rounded-md border border-amber-200/80 bg-white/80 p-0.5">
          {matches.map((student) => {
            const active = student.id === selectedId;
            return (
              <li key={student.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setSelectedId(student.id);
                    changeRoll(student.rollNo);
                  }}
                  className={cn(
                    "w-full rounded-md px-2 py-1 text-left text-xs transition",
                    active
                      ? "bg-emerald-100 font-medium text-emerald-950 ring-1 ring-emerald-300"
                      : "text-amber-950 hover:bg-amber-100/80",
                  )}
                >
                  {matchLabel(student)}
                </button>
              </li>
            );
          })}
        </ul>
      ) : matches.length === 1 && !blankOrZero ? (
        <>
          <p className="truncate text-[11px] font-medium text-emerald-900">{matchLabel(matches[0]!)}</p>
          {unnamedPick ? (
            <p className="text-[11px] text-amber-900/80">
              No name saved for this reg — type it from the OMR (optional). It is kept for future scans.
            </p>
          ) : null}
        </>
      ) : walkInEntry ? (
        <p className={cn("text-[11px]", editMode ? "text-emerald-900/80" : "text-amber-900/80")}>
          {portal === "admin" && rollComplete && !blankOrZero
            ? "New student — enter the name; added to the Students page on Save"
            : editMode
              ? `Leave reg empty and enter name · Class ${walkInClass ?? "—"} stays the same`
              : "Not on student list — enter student name (this test only)"}
          {sections.length === 0 ? " · Section A" : ""}
        </p>
      ) : editMode ? (
        <p className="text-[11px] text-emerald-900/70">
          Change reg and Confirm, or clear reg and enter a name
        </p>
      ) : lookupError && rollComplete ? (
        <p className="text-[11px] text-amber-900/80">{shortLookupError(lookupError)}</p>
      ) : null}
    </div>
  );
}

function shortLookupError(message: string) {
  if (/no student/i.test(message)) return "No student with this registration";
  if (/pick a school/i.test(message)) return "School required for lookup";
  if (/matches \d+ students/i.test(message)) return message;
  return message.length > 60 ? `${message.slice(0, 57)}…` : message;
}
