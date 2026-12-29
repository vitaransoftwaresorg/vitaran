"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Camera, Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { ScanPortal } from "@/services/scans";
import type { ScanPreview, TestIdCheck } from "@/types/scan";
import { registerOmrPdfDirect } from "./client-upload";
import {
  examPatternOptionsForClassLevel,
  type ExamPattern,
} from "./exam-pattern";
import { fileNameHasTestNumber } from "./pdf-file-name";
import { startPdfJob } from "./pdf-batch";
import { bindPendingIdentityAction, checkTestIdAction } from "./actions";
import { DocumentScanner } from "./document-scanner";
import { OmrRollRecovery } from "./omr-roll-recovery";
import type { OmrStudentMatch } from "./omr-student-actions";
import { requestTiltPermission } from "./phone-tilt";
import { getOmScanSetup, majorityWalkInFromBatch, setOmScanSetup } from "./batch-store";
import { canRecoverRoll, normalizeRollNo, ROLL_LENGTH, rollInput } from "./roll-helpers";
import { FULL_PAGE_QUAD, type SheetQuad } from "./sheet-detect";
import { getOmrUploadAuthAction } from "./upload-auth";
import type { ScanQueueItem } from "./queue-item";
import type { PreviewScanFailure } from "./actions";
import { detectPhoneClient } from "./use-is-phone";

type ScanFn = (
  form: FormData,
) => Promise<{ ok: true; result: ScanPreview } | PreviewScanFailure>;

const MAX_SIDE = 4096;
const JPEG_QUALITY = 0.97;
const MAX_BYTES = 8_000_000;

function isPdfFile(file: File) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

function usePhone() {
  const [phone, setPhone] = useState<boolean | null>(null);
  useEffect(() => {
    const sync = () => setPhone(detectPhoneClient());
    sync();
    const coarse = window.matchMedia("(pointer: coarse)");
    const hover = window.matchMedia("(hover: none)");
    coarse.addEventListener("change", sync);
    hover.addEventListener("change", sync);
    return () => {
      coarse.removeEventListener("change", sync);
      hover.removeEventListener("change", sync);
    };
  }, []);
  return phone;
}

function loadImage(source: Blob) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(source);
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read this photo."));
    };
    image.src = url;
  });
}

function isJpeg(source: Blob) {
  return source.type === "image/jpeg" || source.type === "image/jpg";
}

export async function asJpegFile(source: Blob) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not read this photo.");
  try {
    const bitmap = await createImageBitmap(source, { imageOrientation: "from-image" } as ImageBitmapOptions);
    const width = bitmap.width;
    const height = bitmap.height;
    if (isJpeg(source) && source.size > 0 && source.size <= MAX_BYTES && Math.max(width, height) <= MAX_SIDE) {
      bitmap.close();
      return new File([source], "omr.jpg", { type: "image/jpeg" });
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(1, width, height));
    canvas.width = Math.max(2, Math.round(width * scale));
    canvas.height = Math.max(2, Math.round(height * scale));
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
  } catch {
    const image = await loadImage(source);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (isJpeg(source) && source.size > 0 && source.size <= MAX_BYTES && Math.max(width, height) <= MAX_SIDE) {
      return new File([source], "omr.jpg", { type: "image/jpeg" });
    }
    const scale = Math.min(1, MAX_SIDE / Math.max(1, width, height));
    canvas.width = Math.max(2, Math.round(width * scale));
    canvas.height = Math.max(2, Math.round(height * scale));
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  if (!blob) throw new Error("Could not read this photo.");
  return new File([blob], "omr.jpg", { type: "image/jpeg" });
}

const TEST_ID_MAX_LENGTH = 8;
const TEST_ID_PATTERN = /^\d{6,8}$/;
const testIdInput = (value: string) => value.replace(/\D/g, "").slice(0, TEST_ID_MAX_LENGTH);

/** Admin OMR picker: platform answers (not a school override). */
const SCHOOL_KEY_PLATFORM = "__platform__";

type TestCheckState =
  | {
      value: string;
      ok: true;
      keys: TestIdCheck["keys"];
      schoolKeys: NonNullable<TestIdCheck["schoolKeys"]>;
      programKeys: NonNullable<TestIdCheck["programKeys"]>;
    }
  | { value: string; ok: false; message: string };

function toCheckState(
  value: string,
  result: ({ ok: true } & TestIdCheck) | { ok: false; message: string },
): TestCheckState {
  return result.ok
    ? {
        value,
        ok: true,
        keys: result.keys,
        schoolKeys: result.schoolKeys ?? [],
        programKeys: result.programKeys ?? [],
      }
    : { value, ok: false, message: result.message };
}

export function ScanCamera({
  portal,
  onScanned,
  onQueued,
  scanAction,
  testId = "",
  onTestId,
  examPattern = "",
  onExamPattern,
}: {
  portal: ScanPortal;
  onScanned: (result: ScanPreview) => void;
  onQueued?: (items: ScanQueueItem[]) => void;
  scanAction: ScanFn;
  testId?: string;
  onTestId?: (value: string) => void;
  examPattern?: string;
  onExamPattern?: (value: ExamPattern | "") => void;
}) {
  const phone = usePhone();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const cameraRef = useRef<HTMLInputElement>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [testCheck, setTestCheck] = useState<TestCheckState | null>(null);
  /**
   * Admin only when school keys exist for the test ID.
   * `null` = not chosen yet; platform sentinel = platform key; else school key id.
   */
  const [schoolKeyPickRaw, setSchoolKeyPick] = useState<string | null>(
    () => getOmScanSetup().schoolKeyPick,
  );
  const [programKeyPickRaw, setProgramKeyPick] = useState<string | null>(
    () => getOmScanSetup().programKeyPick,
  );
  const [rollError, setRollError] = useState<string | null>(null);
  const [rollMatches, setRollMatches] = useState<OmrStudentMatch[]>([]);
  const [rollHint, setRollHint] = useState("");
  const retryRef = useRef<{ source: Blob; corners?: SheetQuad; previewId?: string } | null>(null);
  /** Tracks last test ID we checked — only reset pattern/key when the ID actually changes. */
  const prevTestRef = useRef(testId.trim());
  const enteredTest = testId.trim();
  const testComplete = TEST_ID_PATTERN.test(enteredTest);
  const checked = testComplete && testCheck?.value === enteredTest ? testCheck : null;
  const programKeys = portal === "admin" && checked?.ok ? (checked.programKeys ?? []) : [];
  // Once the check finishes, a pick that is no longer offered counts as not chosen.
  const programKeyPick =
    checked?.ok &&
    programKeyPickRaw != null &&
    !programKeys.some((row) => row.id === programKeyPickRaw)
      ? null
      : programKeyPickRaw;
  const showProgramKeyPicker = programKeys.length > 1;
  const selectedProgramKey =
    showProgramKeyPicker && programKeyPick && programKeys.some((row) => row.id === programKeyPick)
      ? programKeyPick
      : programKeys.length === 1
        ? programKeys[0]!.id
        : "";
  const selectedProgramCode =
    programKeys.find((row) => row.id === selectedProgramKey)?.programCode ?? null;
  const schoolKeys =
    portal === "admin" && checked?.ok
      ? (checked.schoolKeys ?? []).filter(
          (row) => !selectedProgramCode || row.programCode === selectedProgramCode,
        )
      : [];
  const schoolKeyPick =
    checked?.ok &&
    schoolKeyPickRaw != null &&
    schoolKeyPickRaw !== SCHOOL_KEY_PLATFORM &&
    !schoolKeys.some((row) => row.id === schoolKeyPickRaw)
      ? null
      : schoolKeyPickRaw;
  // Show Platform/School picker when this test ID has at least one school key.
  const showSchoolKeyPicker = schoolKeys.length >= 1;
  const selectedSchoolKey =
    showSchoolKeyPicker &&
    schoolKeyPick &&
    schoolKeyPick !== SCHOOL_KEY_PLATFORM &&
    schoolKeys.some((row) => row.id === schoolKeyPick)
      ? schoolKeyPick
      : "";
  const programKeyReady = !showProgramKeyPicker || programKeyPick != null;
  const hasPlatformKey =
    programKeys.length > 0 ||
    (checked?.ok ? checked.keys : []).some(
      (row) => row.keyKind === "platform" || row.keyKind === "customized",
    );
  const baseKeyLabel = (checked?.ok ? checked.keys : []).some(
    (row) =>
      row.keyKind === "customized" &&
      (!selectedProgramCode || row.programCode === selectedProgramCode),
  )
    ? "Customized key"
    : "Platform";
  const schoolKeyReady =
    !showSchoolKeyPicker ||
    (schoolKeyPick != null && (hasPlatformKey || schoolKeyPick !== SCHOOL_KEY_PLATFORM));
  /** School pick scores with that school key only. Do not also send the platform key. */
  const scanSchoolKeyId = selectedSchoolKey || undefined;
  const scanAnswerKeyId = selectedSchoolKey ? undefined : selectedProgramKey || undefined;
  const patternClassLevel = checked?.ok
    ? (programKeys.find((row) => row.id === selectedProgramKey)?.classLevel ??
      checked.keys[0]?.classLevel)
    : undefined;
  const patternOptions = useMemo(
    () =>
      patternClassLevel != null ? examPatternOptionsForClassLevel(patternClassLevel) : [],
    [patternClassLevel],
  );
  const patternReady = patternOptions.some((row) => row.value === examPattern);
  const testReady = Boolean(checked?.ok) && patternReady && programKeyReady && schoolKeyReady;
  const patternHint =
    patternClassLevel != null && patternClassLevel <= 5
      ? "Maths, Sciences, or Maths Sciences"
      : "Maths, Physics, Chemistry, Biology, or MPCB / PCB / MPC";

  useEffect(() => {
    if (!checked?.ok || !examPattern) return;
    // Wait until options exist — remounting a saved session must not wipe the pattern.
    if (patternOptions.length === 0) return;
    if (patternOptions.some((row) => row.value === examPattern)) return;
    onExamPattern?.("");
  }, [checked?.ok, examPattern, onExamPattern, patternOptions]);

  useEffect(() => {
    if (!testComplete) return;
    const switched = prevTestRef.current !== enteredTest;
    if (switched) {
      prevTestRef.current = enteredTest;
      // Switching to a different test ID → clear pickers (keep them when remounting same session).
      setSchoolKeyPick(null);
      setProgramKeyPick(null);
      setOmScanSetup({ schoolKeyPick: null, programKeyPick: null });
      onExamPattern?.("");
    }
    let live = true;
    void checkTestIdAction(portal, enteredTest).then((result) => {
      if (!live) return;
      const state = toCheckState(enteredTest, result);
      setTestCheck(state);
      if (state.ok && state.programKeys.length === 1) {
        setProgramKeyPick(state.programKeys[0]!.id);
        setOmScanSetup({ programKeyPick: state.programKeys[0]!.id });
      }
    });
    return () => {
      live = false;
    };
  }, [portal, enteredTest, testComplete, onExamPattern]);

  useEffect(() => {
    setOmScanSetup({ schoolKeyPick, programKeyPick });
  }, [schoolKeyPick, programKeyPick]);

  /** Every scan and upload needs a 6–8 digit test ID that has an answer key. Returns keys when ok. */
  async function verifyTestId(): Promise<false | TestIdCheck["keys"]> {
    if (!testComplete) {
      toast.error("Enter the test ID from the answer key first.");
      return false;
    }
    if (showProgramKeyPicker && programKeyPick == null) {
      toast.error("Select which program answer key to use.");
      return false;
    }
    if (!patternReady) {
      toast.error(`Choose the exam pattern (${patternHint}).`);
      return false;
    }
    if (showSchoolKeyPicker && schoolKeyPick == null) {
      toast.error("Select Platform key or a school key first.");
      return false;
    }
    if (checked) {
      if (!checked.ok) {
        toast.error(checked.message);
        return false;
      }
      return checked.keys;
    }
    const result = await checkTestIdAction(portal, enteredTest);
    const state = toCheckState(enteredTest, result);
    setTestCheck(state);
    if (!state.ok) {
      toast.error(state.message);
      return false;
    }
    return state.keys;
  }

  function patternField(id: string) {
    if (!checked?.ok) return null;
    return (
      <div className="space-y-1.5">
        <Label htmlFor={id} className="text-xs font-semibold tracking-wider text-neutral-500 uppercase">
          Exam pattern
        </Label>
        <Select
          items={patternOptions.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          value={patternReady ? examPattern : null}
          disabled={busy}
          onValueChange={(value) => {
            if (value == null) return;
            onExamPattern?.(value as ExamPattern);
          }}
        >
          <SelectTrigger id={id} className="h-11 w-full rounded-xl bg-white px-3.5 text-sm">
            <SelectValue placeholder="Select exam pattern" />
          </SelectTrigger>
          <SelectContent
            alignItemWithTrigger={false}
            className="min-w-(--anchor-width) w-auto max-w-[min(100vw-2rem,28rem)]"
          >
            {patternOptions.map((option) => (
              <SelectItem key={option.value} value={option.value} className="whitespace-normal">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[11px] text-neutral-500">
          Choose {patternHint}. Single subjects are listed first.
        </p>
      </div>
    );
  }

  function programKeyField(id: string) {
    if (!showProgramKeyPicker) return null;
    const items = programKeys.map((row) => ({
      value: row.id,
      label: `${row.programName} · Test ${row.testNumber} · Class ${row.classLevel}`,
    }));
    const pickValid = programKeyPick != null && programKeys.some((row) => row.id === programKeyPick);
    return (
      <div className="space-y-1.5 rounded-xl border border-brand-200 bg-brand-50/60 p-3">
        <Label htmlFor={id} className="text-xs font-semibold tracking-wider text-brand-800 uppercase">
          Select program
        </Label>
        <Select
          items={items}
          value={pickValid ? programKeyPick : null}
          disabled={busy}
          onValueChange={(value) => {
            if (value == null) {
              setProgramKeyPick(null);
              return;
            }
            setProgramKeyPick(value);
            setSchoolKeyPick(null);
          }}
        >
          <SelectTrigger id={id} className="h-11 w-full rounded-xl bg-white px-3.5 text-sm">
            <SelectValue placeholder="Choose program answer key" />
          </SelectTrigger>
          <SelectContent>
            {items.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[11px] text-brand-900/80">
          This test ID is used by {programKeys.length} programs. Pick which program key to use for
          scoring.
        </p>
      </div>
    );
  }

  function schoolKeyField(id: string) {
    // Hidden unless this regular test ID already has at least one school key.
    if (!showSchoolKeyPicker) return null;
    const items = [
      ...(hasPlatformKey ? [{ value: SCHOOL_KEY_PLATFORM, label: baseKeyLabel }] : []),
      ...schoolKeys.map((row) => ({
        value: row.id,
        label: row.sectionName?.trim()
          ? `School key · ${row.schoolName} · Section ${row.sectionName.trim()}`
          : `School key · ${row.schoolName}`,
      })),
    ];
    const pickValid =
      (hasPlatformKey && schoolKeyPick === SCHOOL_KEY_PLATFORM) ||
      (schoolKeyPick != null && schoolKeys.some((row) => row.id === schoolKeyPick));
    return (
      <div className="space-y-1.5">
        <Label htmlFor={id} className="text-xs font-semibold tracking-wider text-neutral-500 uppercase">
          Answer key
        </Label>
        <Select
          items={items}
          value={pickValid ? schoolKeyPick : null}
          disabled={busy || (showProgramKeyPicker && !programKeyReady)}
          onValueChange={(value) => {
            if (value == null) {
              setSchoolKeyPick(null);
              return;
            }
            setSchoolKeyPick(value);
          }}
        >
          <SelectTrigger id={id} className="h-11 w-full rounded-xl bg-white px-3.5 text-sm">
            <SelectValue placeholder="Select answer key" />
          </SelectTrigger>
          <SelectContent>
            {items.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[11px] text-neutral-500">
          {baseKeyLabel} scores with that key. School key scores with that school key only.
        </p>
      </div>
    );
  }

  const chosenSchool = schoolKeys.find((row) => row.id === schoolKeyPick);
  const chosenKeyLine = !showSchoolKeyPicker
    ? null
    : schoolKeyPick === SCHOOL_KEY_PLATFORM
      ? baseKeyLabel
      : chosenSchool
        ? chosenSchool.sectionName?.trim()
          ? `School key · ${chosenSchool.schoolName} · Section ${chosenSchool.sectionName.trim()}`
          : `School key · ${chosenSchool.schoolName}`
        : null;

  const testHint = !enteredTest ? (
    <p className="text-[11px] text-neutral-500">Enter the test ID first, then upload.</p>
  ) : !testComplete ? (
    <p className="text-[11px] text-neutral-500">
      Enter 6–8 digits ({enteredTest.length}/{TEST_ID_MAX_LENGTH})
    </p>
  ) : !checked ? (
    <p className="flex items-center gap-1.5 text-[11px] text-neutral-500">
      <Loader2 className="size-3 animate-spin" />
      Checking test ID…
    </p>
  ) : checked.ok ? (
    portal === "admin" ? (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900">
        {chosenKeyLine ? (
          <p className="font-semibold">
            {chosenKeyLine}
            {checked.keys[0]
              ? ` · ${checked.keys[0].programName} · Test ${checked.keys[0].testNumber} · Class ${checked.keys[0].classLevel}`
              : ""}
          </p>
        ) : (
          checked.keys.map((key, index) => (
            <p
              key={`${key.owner ?? "platform"}:${key.sectionName ?? ""}:${key.programCode}:${key.classLevel}:${key.testNumber}:${index}`}
              className="font-semibold"
            >
              {key.keyKind === "school"
                ? "School key"
                : key.keyKind === "customized"
                  ? "Customized key"
                  : "Platform"}
              {key.owner && key.owner !== "Platform" ? ` · ${key.owner}` : ""}
              {key.sectionName ? ` · Section ${key.sectionName}` : ""}
              {` · ${key.programName} · Test ${key.testNumber} · Class ${key.classLevel}`}
            </p>
          ))
        )}
      </div>
    ) : (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-900">
        {checked.keys.map((key, index) => (
          <p
            key={`${key.programCode}:${key.classLevel}:${key.testNumber}:${index}`}
            className="font-semibold"
          >
            {key.keyKind === "school"
              ? "School key"
              : key.keyKind === "customized" || (key.owner && key.owner !== "Platform")
                ? "Customized key"
                : "Platform"}
            {` · ${key.programName} · Test ${key.testNumber} · Class ${key.classLevel}`}
          </p>
        ))}
      </div>
    )
  ) : (
    <p className="text-[11px] font-medium text-red-700">{checked.message}</p>
  );

  async function readPhoto(
    source: Blob,
    corners?: SheetQuad,
    forcedRoll?: string,
    forcedSchoolId?: string,
    forcedName?: string,
    forcedSectionId?: string,
    placement?: { classLevel?: number; programCode?: string },
  ) {
    const file = await asJpegFile(source);
    const form = new FormData();
    form.append("file", file);
    if (testId.trim()) form.append("testId", testId.trim());
    if (examPattern) form.append("examPattern", examPattern);
    if (scanSchoolKeyId) form.append("schoolKeyId", scanSchoolKeyId);
    if (scanAnswerKeyId) form.append("answerKeyId", scanAnswerKeyId);
    const roll = rollInput(forcedRoll ?? "");
    if (forcedName?.trim()) {
      form.append("rollNo", normalizeRollNo(roll));
      form.append("studentName", forcedName.trim());
    } else if (roll.length === ROLL_LENGTH) {
      form.append("rollNo", roll);
    }
    if (forcedSchoolId) form.append("schoolId", forcedSchoolId);
    if (forcedSectionId) form.append("sectionId", forcedSectionId);
    if (placement?.classLevel) form.append("classLevel", String(placement.classLevel));
    if (placement?.programCode) form.append("programCode", placement.programCode);
    if (corners) form.append("corners", JSON.stringify(corners.map((p) => [p.x, p.y])));
    return scanAction(form);
  }

  function rememberRollFailure(
    source: Blob,
    corners: SheetQuad | undefined,
    result: PreviewScanFailure,
  ) {
    if (!canRecoverRoll(result.message) && !(result.matches && result.matches.length > 1)) return;
    retryRef.current = { source, corners, previewId: result.previewId };
    setRollError(result.message);
    setRollMatches(result.matches ?? []);
    setRollHint(result.rollNo ?? "");
  }

  async function submit(source: Blob, corners?: SheetQuad) {
    if (!(await verifyTestId())) return;
    setBusy(true);
    setStatus("Reading sheet…");
    setRollError(null);
    setRollMatches([]);
    setRollHint("");
    try {
      const result = await readPhoto(source, corners);
      if (!result.ok) {
        toast.error(result.message);
        rememberRollFailure(source, corners, result);
        return;
      }
      retryRef.current = null;
      setRollError(null);
      setRollMatches([]);
      setRollHint("");
      onScanned(result.result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read this sheet. Try again.");
    } finally {
      setBusy(false);
      setStatus("");
    }
  }

  async function saveFailedWithRoll(
    typedRoll: string,
    schoolId?: string,
    studentName?: string,
    sectionId?: string,
    placement?: { classLevel?: number; programCode?: string },
  ) {
    const pending = retryRef.current;
    if (!pending) return;
    const typed = rollInput(typedRoll);
    const walkIn = Boolean(studentName?.trim());
    if (!walkIn && typed.length !== ROLL_LENGTH) {
      toast.error("Enter the 7-digit registration number, then confirm.");
      return;
    }
    if (walkIn && typed.length > 0 && typed.length !== ROLL_LENGTH) {
      toast.error("Registration number must be 7 digits, or empty with a name");
      return;
    }
    if (!(await verifyTestId())) return;
    setBusy(true);
    setStatus(studentName?.trim() ? "Applying walk-in…" : "Applying registration…");
    try {
      const batchPlace = majorityWalkInFromBatch();
      const identity = {
        rollNo: walkIn ? normalizeRollNo(typed) : typed,
        studentName: studentName?.trim() || undefined,
        schoolId: schoolId || batchPlace.schoolId || undefined,
        sectionId: sectionId || undefined,
        classLevel: placement?.classLevel ?? batchPlace.classLevel,
        programCode: placement?.programCode ?? batchPlace.programCode,
      };
      // Answers already scored at scan — bind only (no bubble re-read).
      const result = pending.previewId
        ? await bindPendingIdentityAction(portal, pending.previewId, identity)
        : await readPhoto(
            pending.source,
            undefined,
            typed,
            identity.schoolId,
            studentName,
            sectionId,
            {
              classLevel: identity.classLevel,
              programCode: identity.programCode,
            },
          );
      if (!result.ok) {
        toast.error(result.message);
        // Keep recovery open so they can pick another student or fix the number.
        rememberRollFailure(pending.source, pending.corners, {
          ...result,
          previewId: result.previewId ?? pending.previewId,
        });
        return;
      }
      retryRef.current = null;
      setRollError(null);
      setRollMatches([]);
      setRollHint("");
      onScanned(result.result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not apply registration. Try again.");
    } finally {
      setBusy(false);
      setStatus("");
    }
  }

  function failedRollPanel() {
    if (!rollError || !canRecoverRoll(rollError)) return null;
    return (
      <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-3">
        <div className="space-y-0.5">
          <p className="text-xs font-semibold text-amber-950">Registration could not be read</p>
          <p className="text-[11px] leading-snug text-amber-900/85">
            Search the student by 7-digit registration number, confirm, then the sheet is ready to
            save. You do not need to rescan.
          </p>
          <p className="truncate text-[11px] text-amber-900/70">{rollError}</p>
        </div>
        <OmrRollRecovery
          portal={portal}
          message={rollError}
          busy={busy}
          initialMatches={rollMatches}
          initialRollNo={rollHint}
          onSaveWithRoll={(roll, schoolId, studentName, sectionId, placement) =>
            void saveFailedWithRoll(roll, schoolId, studentName, sectionId, placement)
          }
        />
      </div>
    );
  }

  async function submitPdf(file: File) {
    const forcedTestId = testId.trim();
    if (!forcedTestId) {
      toast.error("Enter the test ID from the answer key before uploading the PDF.");
      return;
    }
    const keys = await verifyTestId();
    if (!keys) return;
    const testNumber = keys[0]?.testNumber;
    if (testNumber != null && !fileNameHasTestNumber(file.name, testNumber)) {
      toast.error(`Rejected: file name must include Test ${testNumber}`, {
        description: `This test ID is Test ${testNumber}. Upload a PDF whose name contains ${testNumber} by itself (e.g. “v school ${testNumber}.pdf” or “schoolsrk${testNumber}.pdf”). Your file “${file.name}” does not match — a longer number like ${testNumber}6, a different number, or no number is not accepted.`,
      });
      return;
    }
    setBusy(true);
    setStatus("Uploading PDF…");
    try {
      const auth = await getOmrUploadAuthAction(portal);
      if (!auth.ok) {
        toast.error(auth.message);
        return;
      }
      const { batchId, pageCount, examPattern: resolvedPattern } = await registerOmrPdfDirect(
        auth.uploadUrl,
        auth.token,
        file,
        forcedTestId,
        examPattern,
        scanSchoolKeyId,
        scanAnswerKeyId,
      );
      if (pageCount < 1) {
        toast.error("This PDF has no pages.");
        return;
      }
      toast.message(
        `Reading ${pageCount} student sheet${pageCount === 1 ? "" : "s"} · Test ID ${forcedTestId}`,
        { description: "Reading carries on in the background. Review sheets as they appear." },
      );
      const jobPattern = examPattern || resolvedPattern;
      if (!jobPattern) {
        toast.error(`Choose the exam pattern (${patternHint}).`);
        return;
      }
      await startPdfJob(
        portal,
        {
          batchId,
          fileName: file.name,
          testId: forcedTestId,
          examPattern: jobPattern,
          pageCount,
          done: 0,
          finished: false,
        },
        keys.map((key) => ({
          programName: key.programName,
          classLevel: key.classLevel,
          testNumber: key.testNumber,
          sectionName: key.sectionName,
        })),
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not read this PDF.");
    } finally {
      setBusy(false);
      setStatus("");
    }
  }

  function onPick(event: ChangeEvent<HTMLInputElement>, batch: boolean) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) {
      toast.error(phone ? "Take a photo of the OMR sheet." : "Pick photos or a PDF of OMR sheets.");
      return;
    }
    const pdf = files.find(isPdfFile);
    if (pdf) {
      if (files.length > 1) toast.message("Using the PDF — extra image files were ignored.");
      void submitPdf(pdf);
      return;
    }
    if (batch) {
      onQueued?.(
        files.slice(1).map((file) => ({
          kind: "file" as const,
          file,
          testId: testId.trim() || undefined,
          examPattern: examPattern || undefined,
          schoolKeyId: scanSchoolKeyId,
          answerKeyId: scanAnswerKeyId,
        })),
      );
    }
    void submit(files[0]!);
  }

  if (phone === null) {
    return <div className="aspect-[3/4] w-full rounded-2xl bg-neutral-100" />;
  }

  if (!phone) {
    return (
      <div className="space-y-3">
        <div className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-4">
          <div className="space-y-1.5">
            <Label htmlFor="scan-test-desktop" className="text-xs font-semibold tracking-wider text-neutral-500 uppercase">
              Test ID
            </Label>
            <Input
              id="scan-test-desktop"
              inputMode="numeric"
              autoComplete="off"
              maxLength={TEST_ID_MAX_LENGTH}
              value={testId}
              disabled={busy}
              placeholder="6–8 digits, as on the OMR"
              className="h-11 rounded-xl px-3.5 text-base tracking-widest tabular-nums"
              onChange={(event) => onTestId?.(testIdInput(event.currentTarget.value))}
            />
            {testHint}
          </div>
          {programKeyField("scan-program-key-desktop")}
          {patternField("scan-pattern-desktop")}
          {schoolKeyField("scan-school-key-desktop")}
          {failedRollPanel()}
        </div>
        <label
          aria-disabled={!testReady || busy}
          onClick={(event) => {
            if (busy || testReady) return;
            event.preventDefault();
            toast.error(
              checked && !checked.ok
                ? checked.message
                : showProgramKeyPicker && programKeyPick == null
                  ? "Select which program answer key to use."
                  : !patternReady
                    ? `Choose the exam pattern (${patternHint}).`
                    : showSchoolKeyPicker && schoolKeyPick == null
                      ? "Select Platform key or a school key first."
                      : "Enter a valid test ID first, then upload.",
            );
          }}
          className={cn(
            "flex min-h-48 cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-neutral-300 bg-white px-6 py-10 text-center",
            busy && "pointer-events-none opacity-60",
            !testReady && !busy && "cursor-not-allowed bg-neutral-50 opacity-60",
          )}
        >
          <input
            type="file"
            accept="image/*,application/pdf,.pdf"
            multiple
            className="hidden"
            disabled={busy || !testReady}
            onChange={(event) => onPick(event, true)}
          />
          {busy ? <Loader2 className="size-8 animate-spin text-brand-800" /> : <Upload className="size-8 text-brand-800" />}
          <p className="text-sm font-semibold text-neutral-900">
            {busy
              ? status || "Working…"
              : testReady
                ? "Upload OMR photos or a PDF"
                : checked?.ok
                  ? !patternReady
                    ? "Choose the exam pattern to upload"
                    : showSchoolKeyPicker
                      ? "Select Platform key or a school key"
                      : "Enter the test ID to upload"
                  : "Enter the test ID to upload"}
          </p>
          <p className="text-xs text-neutral-500">
            One sheet, a photo batch, or one PDF with up to 500 student sheets (one page each). Large PDFs are
            read on the server in the background — sheets appear as they finish. JPEG, PNG, HEIC, or PDF.
          </p>
        </label>
      </div>
    );
  }

  function openCamera() {
    if (!testComplete) {
      toast.error("Enter the test ID from the answer key first.");
      return;
    }
    if (!checked) {
      toast.message("Checking the test ID — tap again in a moment.");
      return;
    }
    if (!checked.ok) {
      toast.error(checked.message);
      return;
    }
    if (showProgramKeyPicker && programKeyPick == null) {
      toast.error("Select which program answer key to use.");
      return;
    }
    if (!patternReady) {
      toast.error(`Choose the exam pattern (${patternHint}).`);
      return;
    }
    if (showSchoolKeyPicker && schoolKeyPick == null) {
      toast.error("Select Platform key or a school key first.");
      return;
    }
    if (typeof navigator.mediaDevices?.getUserMedia === "function") {
      requestTiltPermission();
      setScannerOpen(true);
    } else cameraRef.current?.click();
  }

  return (
    <div className="space-y-3">
      {scannerOpen ? (
        <DocumentScanner
          onClose={() => setScannerOpen(false)}
          onUnavailable={() => {
            setScannerOpen(false);
            toast.message("Using the phone camera app instead.");
            cameraRef.current?.click();
          }}
          onCapture={(file, cropped) => {
            setScannerOpen(false);
            void submit(file, cropped ? FULL_PAGE_QUAD : undefined);
          }}
        />
      ) : null}
      <div className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-4">
        <div className="space-y-1.5">
          <Label htmlFor="scan-test" className="text-xs font-semibold tracking-wider text-neutral-500 uppercase">
            Test ID
          </Label>
          <Input
            id="scan-test"
            inputMode="numeric"
            autoComplete="off"
            maxLength={TEST_ID_MAX_LENGTH}
            value={testId}
            disabled={busy}
            placeholder="6–8 digits, as on the OMR"
            className="h-11 rounded-xl px-3.5 text-base tracking-widest tabular-nums"
            onChange={(event) => onTestId?.(testIdInput(event.target.value))}
          />
          {testHint}
        </div>
        {programKeyField("scan-program-key")}
        {patternField("scan-pattern")}
        {schoolKeyField("scan-school-key")}
        {failedRollPanel()}
      </div>
      <input
        ref={cameraRef}
        type="file"
        accept="image/jpeg"
        capture="environment"
        className="hidden"
        disabled={busy}
        onChange={(event) => onPick(event, false)}
      />
      <button
        type="button"
        disabled={busy}
        onClick={openCamera}
        className={cn(
          "flex min-h-48 w-full flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-neutral-300 bg-white px-6 py-10 text-center",
          busy ? "opacity-60" : "cursor-pointer",
        )}
      >
        {busy ? <Loader2 className="size-8 animate-spin text-brand-800" /> : <Camera className="size-8 text-brand-800" />}
        <p className="text-sm font-semibold text-neutral-900">
          {busy
            ? status || "Reading the answers…"
            : testReady
              ? "Scan OMR"
              : checked?.ok
                ? "Choose exam pattern"
                : "Scan OMR"}
        </p>
        {busy ? null : (
          <p className="text-xs text-neutral-500">
            {testReady ? "Tap here to scan the OMR sheet" : "Enter test ID and exam pattern first"}
          </p>
        )}
      </button>
    </div>
  );
}
