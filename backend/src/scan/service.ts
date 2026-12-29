import crypto from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { SchoolType } from "../generated/prisma/enums.js";
import type { Prisma } from "../generated/prisma/client.js";
import * as answerKeyRepository from "../repositories/answer-key.repository.js";
import * as programRepository from "../repositories/program.repository.js";
import * as schoolClassRepository from "../repositories/school-class.repository.js";
import * as adminOperatorRepository from "../repositories/admin-operator.repository.js";
import * as schoolRepository from "../repositories/school.repository.js";
import * as teacherRepository from "../repositories/teacher.repository.js";
import * as sectionRepository from "../repositories/section.repository.js";
import * as studentRepository from "../repositories/student.repository.js";
import {
  applyStudentNameToResults,
  flushOmrPeerRankRefresh,
  rebindOrphanScansForMarkedRolls,
  recordOmrResult,
} from "../services/result.service.js";
import * as studentService from "../services/student.service.js";
import { AppError } from "../utils/app-error.js";

/** Failed PDF page view — already upright (and often with marks table on top). */
export class SheetDisplayError extends AppError {
  readonly displayJpeg: Buffer;
  constructor(statusCode: number, message: string, displayJpeg: Buffer, details?: unknown) {
    super(statusCode, message, details);
    this.name = "SheetDisplayError";
    this.displayJpeg = displayJpeg;
  }
}
import { notifyContentChanged } from "../utils/content-events.js";
import { downloadFileName } from "../utils/download-file-name.js";
import type { SchoolAccountDto } from "../services/school.service.js";
import type { TeacherAccountDto } from "../services/teacher.service.js";
import { asAnswers, asKeyTypeRanges } from "../utils/answer-key-parse.js";
import { logger } from "../utils/logger.js";
import { displaySectionName } from "../utils/section-label.js";
import { isUnnamedStudent } from "../utils/student-name.js";
import { titleCase } from "../utils/title-case.js";
import { fileNameHasTestNumber } from "./pdf-file-name.js";
import { omrPdfPageCount, openOmrPdf } from "./pdf-pages.js";
import {
  batchMetaPath,
  listBatchMetaFilesSync,
  listPendingMetaFilesSync,
  loadBatchPageImage,
  loadPendingImage,
  pendingMetaPath,
  purgeStaleOmrTemp,
  readJsonFileSync,
  removeBatchDir,
  removeOmrPath,
  removePendingDir,
  replacePendingPreview,
  storeBatchPageImage,
  storePendingImages,
  writeJsonFile,
} from "./pending-store.js";
import { readQueued } from "./queue.js";
import type { BubbleMap } from "./detect.js";
import { markedSheetPreview } from "./marked-preview.js";
import {
  isPlausibleRoll,
  pickRollNo,
  pickTestId,
  ensureUprightSource,
  uprightOmrJpeg,
  type SheetCorners,
  type SheetRead,
} from "./read-sheet.js";
import { getObject, putObject } from "../services/object-storage.js";
import {
  defaultExamPatternForClassLevel,
  parseExamPattern,
  scanPatternFitsClass,
  type ExamPattern,
} from "./exam-pattern.js";
import { evaluatedImage, scoreWithKey, scoringFingerprint } from "./regrade.js";
import * as scanRepository from "./repository.js";
import { sheetFlags, type SheetScore } from "./score.js";

void purgeStaleOmrTemp();

/** Dev only: keep uploads so detection can be tuned against real sheets. */
async function keepSample(bytes: Buffer, fileName: string) {
  if (process.env.NODE_ENV === "production") return;
  try {
    const dir = path.resolve(".omr-samples");
    await mkdir(dir, { recursive: true });
    const safe = fileName.replace(/[^\w.-]+/g, "_").slice(-80) || "sheet";
    await writeFile(path.join(dir, `${Date.now()}-${safe}`), bytes);
  } catch {
    // Sampling must never break a scan.
  }
}

const IMAGE_MAX = 8 * 1024 * 1024;
const PDF_MAX = 500 * 1024 * 1024;
/**
 * Production: keep unsaved OMR sheets available across review and deploys.
 * Metadata is also written under OMR_DATA_DIR so PM2 reload does not wipe batches.
 */
const PREVIEW_TTL_MS = 10 * 60 * 60 * 1000;
/** Idle TTL refreshed on every poll / page finish / preview view. */
const PDF_BATCH_TTL_MS = 10 * 60 * 60 * 1000;

type PdfBatchItem = {
  page: number;
  previewId?: string;
  error?: string;
  /** Another page in this PDF that shares the same registration. */
  duplicateOf?: number;
  /** Registration that collided — client removes matching review sheets. */
  rollNo?: string;
  /**
   * True when a later page forced this previously successful sheet into
   * registration recovery (every duplicate sheet must be re-entered).
   */
  demoted?: boolean;
  /** Failed pages keep a small on-disk JPEG so the examiner can see why. */
  imagePath?: string;
};

type PdfBatch = {
  id: string;
  owner: string;
  createdAt: number;
  expires: number;
  /** On-disk PDF path — kept only while pages are still being read. */
  pdfPath: string | null;
  fileName: string;
  pageCount: number;
  /** Forced test ID for every page — never OCR the header for this. */
  testId: string;
  /** Exam pattern for every page in this PDF batch. */
  examPattern: ExamPattern;
  /**
   * Admin-only: school answer key to score with, using only that key.
   * Empty / omitted → platform key only (even if school keys exist).
   */
  schoolKeyId?: string | null;
  /** Admin-only: platform/program key when the same test ID exists on multiple programs. */
  answerKeyId?: string | null;
  items: PdfBatchItem[];
  finished: boolean;
  cancelled: boolean;
};

const pdfBatches = new Map<string, PdfBatch>();

function persistBatch(batch: PdfBatch) {
  void writeJsonFile(batchMetaPath(batch.id), batch).catch((error) => {
    logger.warn({ err: error, batchId: batch.id }, "Could not persist OMR PDF batch");
  });
}

function persistPending(previewId: string, row: Pending) {
  void writeJsonFile(pendingMetaPath(previewId), {
    expires: row.expires,
    context: row.context,
    school: row.school,
    key: row.key,
    identity: row.identity,
    answers: row.answers,
    flags: row.flags,
    score: row.score,
    examPattern: row.examPattern,
    confidence: row.confidence,
    diskDir: row.diskDir,
    sheetBytes: row.sheetBytes,
    bubbles: row.bubbles,
    fileName: row.fileName,
    studentId: row.studentId,
    needsIdentity: row.needsIdentity ?? false,
  }).catch((error) => {
    logger.warn({ err: error, previewId }, "Could not persist OMR preview");
  });
}

function touchBatch(batch: PdfBatch) {
  batch.expires = Date.now() + PDF_BATCH_TTL_MS;
  persistBatch(batch);
}

function touchPending(previewId: string, row: Pending) {
  row.expires = Date.now() + PREVIEW_TTL_MS;
  persistPending(previewId, row);
}

function loadBatchFromDisk(batchId: string): PdfBatch | null {
  const stored = readJsonFileSync<PdfBatch>(batchMetaPath(batchId));
  if (!stored?.id || stored.cancelled) return null;
  // Mid-read process death: keep finished pages, stop pretending the reader is still alive.
  if (!stored.finished) {
    stored.finished = true;
    stored.pdfPath = null;
  }
  pdfBatches.set(stored.id, stored);
  return stored;
}

function getPdfBatch(batchId: string) {
  return pdfBatches.get(batchId) ?? loadBatchFromDisk(batchId);
}

function purgeExpiredPdfBatches() {
  const now = Date.now();
  for (const [id, batch] of pdfBatches) {
    if (batch.expires >= now) continue;
    batch.cancelled = true;
    void dropBatchFiles(batch);
    pdfBatches.delete(id);
  }
  for (const [previewId, row] of pending) {
    if (row.expires >= now) continue;
    void removePendingDir(row.diskDir);
    pending.delete(previewId);
  }
}

function dropBatchPreviews(batch: PdfBatch) {
  for (const item of batch.items) {
    if (!item.previewId) continue;
    const row = getPending(item.previewId);
    if (row) void removePendingDir(row.diskDir);
    pending.delete(item.previewId);
  }
}

async function dropBatchFiles(batch: PdfBatch) {
  dropBatchPreviews(batch);
  await removeOmrPath(batch.pdfPath);
  batch.pdfPath = null;
  await removeBatchDir(batch.id);
}

/** Batches belong to the session that uploaded them (one school, one teacher, or admin operator). */
function ownerOf(context: ScanContext) {
  if (context.kind === "school") return `school:${context.school.id}`;
  if (context.kind === "teacher") return `teacher:${context.teacher.id}`;
  // Root + each employee get their own OMR PDF queue so devices can scan in parallel.
  return `admin:${context.adminId}`;
}

export type ScanContext =
  | { kind: "admin"; adminId: string }
  | { kind: "school"; school: SchoolAccountDto }
  | { kind: "teacher"; teacher: TeacherAccountDto };

type ScanSchool = { id: string; name: string; type: SchoolType };

type ScanKey = Awaited<ReturnType<typeof answerKeyRepository.findAnswerKeys>>[number];

export type ScanDto = {
  id: string;
  previewId?: string;
  testId: string;
  testNumber: number;
  rollNo: string;
  examDate: string | null;
  student: {
    id: string;
    name: string;
    rollNo: string;
    classLevel: number;
    sectionName: string | null;
    programCode: string;
    programName: string;
    schoolId: string;
    schoolName: string;
  };
  flags: Array<{ question: number; reason: string }>;
  subjectScores: SheetScore["subjectScores"];
  correct: number;
  partial: number;
  wrong: number;
  blank: number;
  total: number;
  maxTotal: number;
  confidence: number;
  fileName: string;
  sheetImage?: string;
  answers: Record<string, Array<"A" | "B" | "C" | "D">>;
  keyAnswers?: Record<string, string>;
  /** Per-range Normal vs MCQ scoring — drives partial-credit display. */
  keyTypeRanges?: Array<{
    from: number;
    to: number;
    type: "normal" | "mcq";
    correctMarks: number;
    wrongMarks: number;
  }>;
  /** Platform, or the school name whose key scored this sheet. */
  keyOwner?: string;
  answerKeyId?: string;
  createdAt: string;
};

type Pending = {
  expires: number;
  context: ScanContext;
  school: ScanSchool;
  key: ScanKey;
  identity: {
    rollNo: string;
    testId: string;
    examDate: string | null;
    studentName: string;
    classLevel: number;
    sectionName: string;
    programName: string;
  };
  answers: Record<string, "A" | "B" | "C" | "D" | Array<"A" | "B" | "C" | "D">>;
  flags: ScanDto["flags"];
  score: SheetScore;
  examPattern: ExamPattern;
  confidence: number;
  /** Sheet / raw / preview JPEGs live on disk under this directory (keeps 500-page batches off the heap). */
  diskDir: string;
  sheetBytes: number;
  bubbles?: BubbleMap;
  fileName: string;
  studentId: string | null;
  /**
   * Answers were scored at scan time, but registration / student is not bound yet.
   * Examiner enters reg (or empty + name); bindPendingIdentity — no re-read of bubbles.
   */
  needsIdentity?: boolean;
  /**
   * Admin typed a 7-digit reg + name that is not on the roster: enroll this student on Save
   * (Students page), so the next test recognises the reg.
   */
  enroll?: { programCode: string; sectionId: string | null };
};

/** Admin only — schools / teachers keep reg + name walk-ins on that test's sheet. */
function enrollOnSave(
  context: ScanContext,
  rollNo: string,
  programCode: string | null | undefined,
  sectionId: string | undefined,
): Pending["enroll"] {
  if (context.kind !== "admin" || !/^\d{7}$/.test(rollNo) || !programCode) return undefined;
  return { programCode, sectionId: sectionId ?? null };
}

const pending = new Map<string, Pending>();

function loadPendingFromDisk(previewId: string): Pending | null {
  const stored = readJsonFileSync<Pending>(pendingMetaPath(previewId));
  if (!stored?.diskDir || !stored.expires) return null;
  if (stored.expires < Date.now()) {
    void removePendingDir(stored.diskDir);
    return null;
  }
  pending.set(previewId, stored);
  return stored;
}

function getPending(previewId: string) {
  return pending.get(previewId) ?? loadPendingFromDisk(previewId);
}

function hydrateOmrState() {
  try {
    const now = Date.now();
    for (const { id, filePath } of listBatchMetaFilesSync()) {
      const stored = readJsonFileSync<PdfBatch>(filePath);
      if (!stored?.id || stored.cancelled || stored.expires < now) {
        if (stored?.expires != null && stored.expires < now) void removeBatchDir(id);
        continue;
      }
      if (!stored.finished) {
        stored.finished = true;
        stored.pdfPath = null;
      }
      pdfBatches.set(stored.id, stored);
    }
    for (const { id, filePath } of listPendingMetaFilesSync()) {
      const stored = readJsonFileSync<Pending>(filePath);
      if (!stored?.diskDir || stored.expires < now) {
        if (stored?.diskDir) void removePendingDir(stored.diskDir);
        continue;
      }
      pending.set(id, stored);
    }
    logger.info(
      { batches: pdfBatches.size, previews: pending.size },
      "Restored OMR batches/previews from disk",
    );
  } catch (error) {
    logger.warn({ err: error }, "OMR disk hydrate failed");
  }
}

hydrateOmrState();

async function previewImage(
  image: Buffer,
  read: SheetRead,
  keyAnswers: unknown,
  score: SheetScore,
  keyTypeRanges: unknown = [],
) {
  if (read.bubbles?.points.length) {
    try {
      return await markedSheetPreview(
        read.jpeg,
        read.bubbles,
        read.answers,
        keyAnswers,
        score.subjectScores,
        keyTypeRanges,
      );
    } catch {
      // Fall back to the plain photo below.
    }
  }
  return sharp(image)
    .rotate()
    .resize({ width: 900, height: 1272, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();
}

/** Uploaded photo / PDF page kept as-is apart from orientation, capped so phone photos stay small. */
function rawJpeg(image: Buffer) {
  return sharp(image)
    .rotate()
    .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time) || time > Date.now() + 24 * 60 * 60 * 1000) return "";
  return value;
}

function contextSchool(context: ScanContext): ScanSchool | null {
  if (context.kind === "school") return { id: context.school.id, name: context.school.name, type: context.school.type };
  if (context.kind === "teacher") return { id: context.teacher.school.id, name: context.teacher.school.name, type: context.teacher.school.type };
  return null;
}

/**
 * For admin mixed-school PDF batches: pick the school / class / program that appear
 * most often among ready pending sheets (walk-in inherits the PDF majority).
 */
function majorityPlacementFromPending(context: ScanContext): {
  school: ScanSchool | null;
  classLevel: number | null;
  programCode: string | null;
} {
  const owner = ownerOf(context);
  const schoolCounts = new Map<string, { school: ScanSchool; n: number }>();
  const rows: Pending[] = [];
  for (const row of pending.values()) {
    if (row.expires < Date.now()) continue;
    if (ownerOf(row.context) !== owner) continue;
    rows.push(row);
    const cur = schoolCounts.get(row.school.id);
    if (cur) cur.n += 1;
    else schoolCounts.set(row.school.id, { school: row.school, n: 1 });
  }
  let bestSchool: { school: ScanSchool; n: number } | null = null;
  for (const row of schoolCounts.values()) {
    if (!bestSchool || row.n > bestSchool.n) bestSchool = row;
  }
  const school = bestSchool?.school ?? null;
  const inSchool = school ? rows.filter((row) => row.school.id === school.id) : rows;
  const classCounts = new Map<number, number>();
  const programCounts = new Map<string, number>();
  for (const row of inSchool) {
    classCounts.set(row.identity.classLevel, (classCounts.get(row.identity.classLevel) ?? 0) + 1);
    const code = row.key.programCode?.trim();
    if (code) programCounts.set(code, (programCounts.get(code) ?? 0) + 1);
  }
  let classLevel: number | null = null;
  let classN = 0;
  for (const [level, n] of classCounts) {
    if (n > classN) {
      classN = n;
      classLevel = level;
    }
  }
  let programCode: string | null = null;
  let programN = 0;
  for (const [code, n] of programCounts) {
    if (n > programN) {
      programN = n;
      programCode = code;
    }
  }
  return { school, classLevel, programCode };
}

function majoritySchoolFromPending(context: ScanContext): ScanSchool | null {
  return majorityPlacementFromPending(context).school;
}

/** Save only when the OMR scan pattern matches the student's class/section pattern. */
async function assertScanPatternMatchesClass(
  schoolId: string,
  classLevel: number,
  sectionId: string | null | undefined,
  scanPattern: ExamPattern,
) {
  const classPattern = await resolveClassExamPattern(schoolId, classLevel, sectionId);
  if (scanPatternFitsClass(scanPattern, classPattern)) return;
  throw new AppError(
    422,
    `Exam pattern ${scanPattern} does not fit this student's class pattern ${classPattern}. Scan with ${classPattern} (or a subject it includes), or update the class exam pattern.`,
  );
}

function programNameOf(context: ScanContext, key: ScanKey) {
  const programs =
    context.kind === "school"
      ? context.school.schoolPrograms
      : context.kind === "teacher"
        ? context.teacher.school.schoolPrograms
        : [];
  return programs.find((row) => row.programCode === key.programCode)?.programName ?? key.programCode;
}

type ScanStudent = {
  name: string;
  rollNo: string;
  classLevel: number;
  programCode: string | null;
  sectionId?: string | null;
};

function keyHasAnswers(key: ScanKey) {
  return Object.keys(asAnswers(key.answers)).length > 0;
}

/** School Keys override — not a customized school's own Answer Keys entry. */
function isSchoolOverride(key: ScanKey) {
  return Boolean(key.schoolOverride);
}

/**
 * OMR key order: school section key → school-wide key → base key.
 * Base key is the platform key for regular schools, or the customized key for customized schools.
 * Blank / draft school keys are skipped so grading falls back to the base key.
 */
function rankKeyForSchool(key: ScanKey, school: ScanSchool, sectionId: string | null | undefined) {
  const schoolOverride = isSchoolOverride(key) && key.school?.id === school.id;
  if (schoolOverride && !keyHasAnswers(key)) return 99;
  if (schoolOverride && sectionId && key.sectionId === sectionId) return 0;
  if (schoolOverride && !key.sectionId) return 1;
  if (!key.school && key.type === SchoolType.REGULAR) return 2;
  if (
    school.type === SchoolType.CUSTOMIZED &&
    key.type === SchoolType.CUSTOMIZED &&
    !key.schoolOverride &&
    key.school?.id === school.id
  ) {
    return keyHasAnswers(key) ? 2 : 99;
  }
  return 99;
}

/**
 * Admin base-key pick: platform keys, or customized keys. School overrides are chosen separately.
 */
function keysForForcePlatform(
  keys: ScanKey[],
  _school: ScanSchool | null,
  _sectionId?: string | null,
) {
  return keys
    .filter(
      (key) =>
        !key.schoolOverride &&
        keyHasAnswers(key) &&
        ((!key.school && key.type === SchoolType.REGULAR) ||
          (key.school && key.type === SchoolType.CUSTOMIZED)),
    )
    .sort((a, b) => Number(b.published) - Number(a.published));
}

/** True when this key can grade a sheet for the school (school override or base key). */
function keyVisibleTo(key: ScanKey, school: ScanSchool) {
  // Section school keys belong to this school even before a student section is known.
  if (key.schoolId === school.id && keyHasAnswers(key)) return true;
  return rankKeyForSchool(key, school, undefined) < 99;
}

/** School/teacher hint: the key OMR will actually score with (school override beats platform). */
function displayKeysFor(keys: ScanKey[], school: ScanSchool | null) {
  if (school) {
    const bySlot = new Map<string, ScanKey>();
    for (const key of keys) {
      const slot = `${key.programCode}:${key.classLevel}:${key.testNumber}`;
      const existing = bySlot.get(slot);
      const schoolOwned = Boolean(key.schoolOverride) && key.schoolId === school.id;
      if (!existing) {
        bySlot.set(slot, key);
        continue;
      }
      const existingOwned = Boolean(existing.schoolOverride) && existing.schoolId === school.id;
      if (schoolOwned && !existingOwned) {
        bySlot.set(slot, key);
        continue;
      }
      if (schoolOwned && existingOwned && !key.sectionId && existing.sectionId) {
        bySlot.set(slot, key);
      }
    }
    const picked = [...bySlot.values()];
    if (picked.length) return picked;
  }
  const platformKeys = keys.filter((key) => !key.school && key.type === SchoolType.REGULAR);
  const customizedKeys = keys.filter((key) => key.type === SchoolType.CUSTOMIZED && key.school);
  if (platformKeys.length) return platformKeys;
  if (customizedKeys.length) return customizedKeys;
  return keys;
}

type ResolveKeyOptions = {
  /** Admin picker: score with this school key only (regular override or customized school key). */
  schoolKeyId?: string;
  /** Admin picker: exact platform/program key when several share the test ID. */
  answerKeyId?: string;
  /**
   * Admin platform pick: score with the platform key only.
   * Do not switch to a school override or a customized school key.
   */
  forcePlatform?: boolean;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidOrUndefined(value: string | null | undefined) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed && UUID_RE.test(trimmed) ? trimmed : undefined;
}

/** Admin scan: school pick uses only that school key; otherwise platform only. */
function adminKeyOptions(
  context: ScanContext,
  schoolKeyId?: string | null,
  answerKeyId?: string | null,
): ResolveKeyOptions {
  if (context.kind !== "admin") return {};
  const schoolId = uuidOrUndefined(schoolKeyId);
  if (schoolId) return { schoolKeyId: schoolId };
  return {
    answerKeyId: uuidOrUndefined(answerKeyId),
    forcePlatform: true,
  };
}

function contextProgramCodes(context: ScanContext): Set<string> | null {
  if (context.kind === "school") return new Set(context.school.programCodes);
  if (context.kind === "teacher") return new Set(context.teacher.school.programCodes);
  return null;
}

async function loadSelectedSchoolKey(schoolKeyId: string, testId: string) {
  const schoolKey = await answerKeyRepository.findAnswerKeyById(schoolKeyId);
  if (!schoolKey?.schoolOverride || !schoolKey.schoolId || !keyHasAnswers(schoolKey)) {
    throw new AppError(404, "Selected school answer key was not found.");
  }
  if (schoolKey.testId?.trim().toUpperCase() !== testId.trim().toUpperCase()) {
    throw new AppError(422, "Selected school answer key does not match this test ID.");
  }
  return schoolKey;
}

async function loadSelectedAnswerKey(answerKeyId: string, testId: string) {
  const key = await answerKeyRepository.findAnswerKeyById(answerKeyId);
  if (!key || !keyHasAnswers(key)) {
    throw new AppError(404, "Selected answer key was not found.");
  }
  if (key.testId?.trim().toUpperCase() !== testId.trim().toUpperCase()) {
    throw new AppError(422, "Selected answer key does not match this test ID.");
  }
  if (key.schoolOverride) {
    throw new AppError(422, "Base-key evaluation needs the platform or customized answer key. Select that school key to score with school answers.");
  }
  return key;
}

/** The key must be for the student's class and program as stored in the database. */
async function resolveKey(
  school: ScanSchool | null,
  tests: string[],
  student: ScanStudent,
  options: ResolveKeyOptions = {},
) {
  // Admin picked a school key — score with that key only. Never fall through to the platform key.
  if (options.schoolKeyId) {
    const testId = tests[0] ?? "";
    const key = await loadSelectedSchoolKey(options.schoolKeyId, testId);
    const who = `${student.name || student.rollNo} (${student.rollNo})`;
    if (key.classLevel !== student.classLevel) {
      throw new AppError(
        422,
        `Test ID ${testId} is for Class ${key.classLevel}, but ${who} is in Class ${student.classLevel}.`,
      );
    }
    if (student.programCode && key.programCode !== student.programCode) {
      throw new AppError(
        422,
        `Test ID ${testId} belongs to a different program than ${who}.`,
      );
    }
    return { key, school };
  }

  let lastError: unknown;
  for (const testId of tests) {
    try {
      if (options.answerKeyId) {
        const key = await loadSelectedAnswerKey(options.answerKeyId, testId);
        const who = `${student.name || student.rollNo} (${student.rollNo})`;
        if (key.classLevel !== student.classLevel) {
          throw new AppError(
            422,
            `Test ID ${testId} is for Class ${key.classLevel}, but ${who} is in Class ${student.classLevel}.`,
          );
        }
        if (student.programCode && key.programCode !== student.programCode) {
          throw new AppError(
            422,
            `Test ID ${testId} belongs to a different program than ${who}.`,
          );
        }
        return { key, school };
      }

      const keys = await answerKeyRepository.findAnswerKeys({
        testId: { equals: testId.trim(), mode: "insensitive" },
      });
      const visible = options.forcePlatform
        ? keysForForcePlatform(keys, school, student.sectionId)
        : school
          ? keys
              .map((key) => ({ key, rank: rankKeyForSchool(key, school, student.sectionId) }))
              .filter((row) => row.rank < 99)
              .sort((a, b) => a.rank - b.rank || Number(b.key.published) - Number(a.key.published))
              .map((row) => row.key)
          : keys
              .filter((key) => !key.school)
              .sort((a, b) => Number(b.published) - Number(a.published));
      if (visible.length === 0) {
        throw new AppError(404, `No answer key for test ID ${testId}${school ? ` at ${school.name}` : ""}`);
      }
      const who = `${student.name || student.rollNo} (${student.rollNo})`;
      const sameClass = visible.filter((key) => key.classLevel === student.classLevel);
      if (sameClass.length === 0) {
        const classes = [...new Set(visible.map((key) => key.classLevel))].sort((a, b) => a - b);
        throw new AppError(
          422,
          `Test ID ${testId} is for Class ${classes.join(", ")}, but ${who} is in Class ${student.classLevel}.`,
        );
      }
      const match = student.programCode
        ? sameClass.filter((key) => key.programCode === student.programCode)
        : sameClass;
      if (match.length === 0) {
        throw new AppError(
          422,
          `Test ID ${testId} belongs to a different program than ${who}.`,
        );
      }
      // School/teacher: auto-use school key when present; never show a picker.
      // Customized school keys are primary for that school — no platform/school picker.
      return { key: match[0]!, school };
    } catch (error) {
      lastError = error;
      if (!(error instanceof AppError) || error.statusCode >= 500) throw error;
    }
  }
  throw lastError ?? new AppError(404, "No published answer key for this sheet");
}

/** Answer key for an unregistered walk-in — class/program come from the key (test ID). */
async function resolveWalkInKey(
  school: ScanSchool,
  testId: string,
  options: ResolveKeyOptions = {},
) {
  if (options.schoolKeyId) {
    return loadSelectedSchoolKey(options.schoolKeyId, testId);
  }
  if (options.answerKeyId) {
    return loadSelectedAnswerKey(options.answerKeyId, testId);
  }
  const keys = await answerKeyRepository.findAnswerKeys({
    testId: { equals: testId.trim(), mode: "insensitive" },
  });
  const visible = options.forcePlatform
    ? keysForForcePlatform(keys, school)
    : keys
        .map((key) => ({ key, rank: rankKeyForSchool(key, school, undefined) }))
        .filter((row) => row.rank < 99)
        .sort((a, b) => a.rank - b.rank || Number(b.key.published) - Number(a.key.published))
        .map((row) => row.key);
  if (visible.length === 0) {
    throw new AppError(404, `No answer key for test ID ${testId} at ${school.name}`);
  }
  return visible[0]!;
}

/** Section label for a sheet-only walk-in (never creates a roster student). */
async function walkInSectionLabel(
  schoolId: string,
  programCode: string,
  classLevel: number,
  preferredSectionId?: string | null,
) {
  if (preferredSectionId) {
    const section = await sectionRepository.findSectionById(preferredSectionId);
    if (
      section &&
      section.schoolId === schoolId &&
      section.classLevel === classLevel
    ) {
      return displaySectionName(section.name);
    }
  }
  const program = await programRepository.findProgramByCode(programCode);
  if (!program) return displaySectionName(null);
  const sections = (await sectionRepository.listSectionsBySchool(schoolId)).filter(
    (row) => row.programId === program.id && row.classLevel === classLevel,
  );
  if (sections.length === 0) return displaySectionName(null);
  const namedA = sections.find((row) => row.name.trim().toUpperCase() === "A");
  if (namedA) return displaySectionName(namedA.name);
  if (sections.length === 1) return displaySectionName(sections[0]!.name);
  return displaySectionName(
    [...sections].sort((a, b) => a.name.localeCompare(b.name))[0]!.name,
  );
}

async function walkInProgramLabel(programCode: string, fallback: string) {
  const program = await programRepository.findProgramByCode(programCode);
  return program?.name || fallback;
}

async function loadScanSchool(id: string): Promise<ScanSchool> {
  const school = await schoolRepository.findSchoolById(id);
  if (!school) throw new AppError(404, "School not found");
  return { id: school.id, name: school.name, type: school.type };
}

function isNoStudentError(error: unknown) {
  return error instanceof AppError && /no student with registration number/i.test(error.message);
}

/**
 * Examiner read the name off the OMR for a registration-only roster student — keep it on the
 * roster, its saved OMRs and every class sheet, so later scans of this reg show the name.
 */
async function nameUnnamedStudent<
  T extends {
    id: string;
    name: string;
    rollNo: string;
    classLevel: number;
    schoolId: string;
    program?: { code: string } | null;
  },
>(context: ScanContext, enrolled: T, typedName: string): Promise<T> {
  // Teachers cannot edit students anywhere else — only admin and the student's own school.
  if (context.kind === "teacher") return enrolled;
  if (typedName.length < 2 || !isUnnamedStudent(enrolled.name)) return enrolled;
  await studentRepository.updateStudent(enrolled.id, { name: typedName });
  await scanRepository.renameScansForRoll(enrolled.schoolId, enrolled.rollNo, typedName);
  try {
    await applyStudentNameToResults(enrolled.schoolId, {
      rollNo: enrolled.rollNo,
      name: typedName,
      classLevel: enrolled.classLevel,
      programCode: enrolled.program?.code ?? null,
    });
  } catch (error) {
    logger.warn({ err: error, rollNo: enrolled.rollNo }, "Could not refresh results with new student name");
  }
  notifyContentChanged({ kind: "students", schoolId: enrolled.schoolId });
  return { ...enrolled, name: typedName };
}

function ambiguousRollMatches(
  rows: Array<{
    id: string;
    name: string;
    rollNo: string;
    classLevel: number;
    school: { id: string; name: string };
    program: { name: string } | null;
    section: { name: string } | null;
  }>,
) {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    rollNo: row.rollNo,
    classLevel: row.classLevel,
    sectionName: row.section?.name ?? null,
    programName: row.program?.name ?? null,
    schoolId: row.school.id,
    schoolName: row.school.name,
  }));
}

function throwAmbiguousRoll(
  rollNo: string,
  matched: Array<{
    id: string;
    name: string;
    rollNo: string;
    classLevel: number;
    school: { id: string; name: string };
    program: { name: string } | null;
    section: { name: string } | null;
  }>,
): never {
  throw new AppError(
    422,
    `Registration number ${rollNo} matches ${matched.length} students. Pick one or enter another registration.`,
    {
      code: "AMBIGUOUS_ROLL",
      rollNo,
      matches: ambiguousRollMatches(matched),
    },
  );
}

async function resolveStudent(
  school: ScanSchool | null,
  candidates: string[],
  preferredSchoolId?: string,
) {
  // Examiner picked a school when the same reg exists at more than one school.
  if (preferredSchoolId && !school) {
    const knownRolls = (await studentRepository.listSchoolRolls(preferredSchoolId)).map(
      (row) => row.rollNo,
    );
    const rollNo = pickRollNo(candidates, knownRolls);
    if (rollNo) {
      const enrolled = await studentRepository.findActiveStudentInSchool(preferredSchoolId, rollNo);
      if (enrolled) return enrolled;
    }
  }

  if (school) {
    const knownRolls = (await studentRepository.listSchoolRolls(school.id)).map((row) => row.rollNo);
    const rollNo = pickRollNo(candidates, knownRolls);
    if (!rollNo) {
      const typed = candidates.find((value) => isPlausibleRoll(value));
      throw new AppError(
        422,
        typed
          ? `No student with registration number ${typed} in this school.`
          : "Unable to read the registration number.",
      );
    }
    const enrolled = await studentRepository.findActiveStudentInSchool(school.id, rollNo);
    if (!enrolled) {
      throw new AppError(422, `No student with registration number ${rollNo} in this school.`);
    }
    return enrolled;
  }
  const digits = [...new Set(candidates.filter(isPlausibleRoll))];
  const hits = [];
  for (const roll of digits.length ? digits : [pickRollNo(candidates, [])].filter(Boolean)) {
    hits.push(...(await studentRepository.findActiveStudentsByRollNo(roll)));
  }
  const uniqueHits = [...new Map(hits.map((row) => [row.id, row])).values()];
  if (uniqueHits.length === 1) return uniqueHits[0]!;
  const rollNo = pickRollNo(candidates, uniqueHits.map((row) => row.rollNo));
  const matched = uniqueHits.filter((row) => row.rollNo.toUpperCase() === rollNo.toUpperCase());
  if (matched.length === 1) return matched[0]!;
  if (matched.length > 1) throwAmbiguousRoll(rollNo!, matched);
  if (!rollNo && !digits.length) {
    throw new AppError(
      422,
      "Unable to read the registration number.",
    );
  }
  throw new AppError(422, `No student with registration number ${rollNo || digits[0] || ""}.`);
}

function asMarked(answers: Pending["answers"]): Record<string, Array<"A" | "B" | "C" | "D">> {
  const out: Record<string, Array<"A" | "B" | "C" | "D">> = {};
  for (const [question, value] of Object.entries(answers)) {
    const marked = (Array.isArray(value) ? value : value ? [value] : []).filter(
      (option): option is "A" | "B" | "C" | "D" => option === "A" || option === "B" || option === "C" || option === "D",
    );
    if (marked.length) out[question] = marked;
  }
  return out;
}

function toDto(row: scanRepository.OmScanRow, previewId?: string): ScanDto {
  const examDate = row.examDate ? row.examDate.toISOString().slice(0, 10) : null;
  return {
    id: row.id,
    previewId,
    testId: row.testId,
    testNumber: row.answerKey.testNumber,
    rollNo: row.rollNo,
    examDate,
    student: {
      id: row.id,
      name: row.studentName || row.rollNo,
      rollNo: row.rollNo,
      classLevel: row.classLevel,
      sectionName: row.sectionName,
      programCode: row.answerKey.programCode,
      programName: row.programName || row.answerKey.programCode,
      schoolId: row.school.id,
      schoolName: row.school.name,
    },
    flags: Array.isArray(row.flags) ? (row.flags as ScanDto["flags"]) : [],
    subjectScores: row.subjectScores as ScanDto["subjectScores"],
    correct: row.correct,
    partial: partialFromSubjectScores(row.subjectScores),
    wrong: row.wrong,
    blank: row.blank,
    total: row.total,
    maxTotal: row.maxTotal,
    confidence: row.confidence,
    fileName: row.fileName,
    answers: asMarked((row.answers as Pending["answers"]) ?? {}),
    keyAnswers: asAnswers(row.answerKey.answers),
    keyTypeRanges: asKeyTypeRanges(row.answerKey.keyTypeRanges),
    keyOwner: row.answerKey.school?.name?.trim() || "Platform",
    answerKeyId: row.answerKey.id,
    createdAt: row.createdAt.toISOString(),
  };
}

function partialFromSubjectScores(scores: unknown) {
  if (!Array.isArray(scores)) return 0;
  return scores.reduce((sum: number, row) => {
    if (!row || typeof row !== "object") return sum;
    const value = (row as { partial?: unknown }).partial;
    return sum + (typeof value === "number" && Number.isFinite(value) ? value : 0);
  }, 0);
}

function unsavedDto(previewId: string, row: Pending, _embedImage = true): ScanDto {
  return {
    id: previewId,
    previewId,
    testId: row.identity.testId,
    testNumber: row.key.testNumber,
    rollNo: row.identity.rollNo,
    examDate: row.identity.examDate,
    student: {
      id: previewId,
      name: row.identity.studentName || row.identity.rollNo,
      rollNo: row.identity.rollNo,
      classLevel: row.identity.classLevel,
      sectionName: row.identity.sectionName || null,
      programCode: row.key.programCode,
      programName: row.identity.programName,
      schoolId: row.school.id,
      schoolName: row.school.name,
    },
    flags: row.flags,
    subjectScores: row.score.subjectScores,
    correct: row.score.correct,
    partial: row.score.partial,
    wrong: row.score.wrong,
    blank: row.score.blank,
    total: row.score.total,
    maxTotal: row.score.maxTotal,
    confidence: row.confidence,
    fileName: row.fileName,
    // PDF batch polls omit base64 — embedding hundreds of JPEGs OOMs the API.
    sheetImage: undefined,
    answers: asMarked(row.answers),
    keyAnswers: asAnswers(row.key.answers),
    keyTypeRanges: asKeyTypeRanges(row.key.keyTypeRanges),
    keyOwner: row.key.school?.name?.trim() || "Platform",
    answerKeyId: row.key.id,
    createdAt: new Date().toISOString(),
  };
}

/** Entered test ID must match an answer key this school can use — checked before any sheet is read. */
/**
 * Live phone/PDF evaluation for this test ID (pending previews or an unfinished PDF batch).
 * Used to lock answer-key edits while sheets are being scored.
 */
export function isOmrEvaluationActiveForTestId(testId: string) {
  const needle = testId.trim().toUpperCase();
  if (!needle) return false;
  purgeExpiredPdfBatches();
  for (const batch of pdfBatches.values()) {
    if (batch.cancelled || batch.finished) continue;
    if (batch.testId.trim().toUpperCase() === needle) return true;
  }
  for (const row of pending.values()) {
    if (row.identity.testId.trim().toUpperCase() === needle) return true;
  }
  return false;
}

export type ActiveOmrScan = {
  id: string;
  ownerKey: string;
  actor: "admin" | "school" | "teacher";
  who: string;
  schoolName: string | null;
  program: string | null;
  testId: string;
  classLevel: number | null;
  mode: "pdf" | "camera" | "both";
  status: "reading" | "unsaved";
  previewCount: number;
  batchId: string | null;
  fileName: string | null;
  pageCount: number | null;
  done: number | null;
};

type ActiveOmrBucket = {
  ownerKey: string;
  actor: ActiveOmrScan["actor"];
  testId: string;
  classLevel: number | null;
  program: string | null;
  schoolName: string | null;
  whoHint: string | null;
  mode: Set<"pdf" | "camera">;
  status: ActiveOmrScan["status"];
  previewCount: number;
  batchId: string | null;
  fileName: string | null;
  pageCount: number | null;
  done: number | null;
  createdAt: number;
};

function parseOwnerKey(ownerKey: string): { actor: ActiveOmrScan["actor"]; id: string } | null {
  const school = ownerKey.match(/^school:(.+)$/);
  if (school) return { actor: "school", id: school[1]! };
  const teacher = ownerKey.match(/^teacher:(.+)$/);
  if (teacher) return { actor: "teacher", id: teacher[1]! };
  const admin = ownerKey.match(/^admin:(.+)$/);
  if (admin) return { actor: "admin", id: admin[1]! };
  return null;
}

function bucketKey(ownerKey: string, testId: string, classLevel: number | null) {
  return `${ownerKey}|${testId.toUpperCase()}|${classLevel ?? "any"}`;
}

/** Live phone/PDF sessions across school, teacher, and admin — for root admin oversight. */
export async function listActiveOmrScans(): Promise<ActiveOmrScan[]> {
  purgeExpiredPdfBatches();
  const buckets = new Map<string, ActiveOmrBucket>();

  const touch = (partial: Omit<ActiveOmrBucket, "mode" | "previewCount" | "status" | "createdAt"> & {
    mode: "pdf" | "camera";
    status: ActiveOmrScan["status"];
    previewCount?: number;
    createdAt: number;
  }) => {
    const key = bucketKey(partial.ownerKey, partial.testId, partial.classLevel);
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, {
        ...partial,
        mode: new Set([partial.mode]),
        previewCount: partial.previewCount ?? 0,
        status: partial.status,
        createdAt: partial.createdAt,
      });
      return;
    }
    existing.mode.add(partial.mode);
    existing.previewCount += partial.previewCount ?? 0;
    if (partial.status === "reading") existing.status = "reading";
    if (!existing.program && partial.program) existing.program = partial.program;
    if (!existing.schoolName && partial.schoolName) existing.schoolName = partial.schoolName;
    if (!existing.whoHint && partial.whoHint) existing.whoHint = partial.whoHint;
    if (!existing.batchId && partial.batchId) existing.batchId = partial.batchId;
    if (!existing.fileName && partial.fileName) existing.fileName = partial.fileName;
    if (existing.pageCount == null && partial.pageCount != null) existing.pageCount = partial.pageCount;
    if (existing.done == null && partial.done != null) existing.done = partial.done;
    existing.createdAt = Math.min(existing.createdAt, partial.createdAt);
  };

  for (const batch of pdfBatches.values()) {
    if (batch.cancelled) continue;
    let classLevel: number | null = null;
    let program: string | null = null;
    let schoolName: string | null = null;
    let whoHint: string | null = null;
    let previewCount = 0;
    for (const item of batch.items) {
      if (!item.previewId) continue;
      const row = getPending(item.previewId);
      if (!row) continue;
      previewCount += 1;
      classLevel ??= row.identity.classLevel;
      program ??= row.identity.programName || row.key.programCode || null;
      schoolName ??= row.school.name;
      if (row.context.kind === "teacher") whoHint ??= row.context.teacher.name;
      else if (row.context.kind === "school") whoHint ??= row.school.name;
    }
    touch({
      ownerKey: batch.owner,
      actor: parseOwnerKey(batch.owner)?.actor ?? "admin",
      testId: batch.testId.trim(),
      classLevel,
      program,
      schoolName,
      whoHint,
      mode: "pdf",
      status: batch.finished ? "unsaved" : "reading",
      previewCount,
      batchId: batch.id,
      fileName: batch.fileName,
      pageCount: batch.pageCount,
      done: batch.items.length,
      createdAt: batch.createdAt,
    });
  }

  const batchPreviewIds = new Set<string>();
  for (const batch of pdfBatches.values()) {
    if (batch.cancelled) continue;
    for (const item of batch.items) {
      if (item.previewId) batchPreviewIds.add(item.previewId);
    }
  }

  for (const [previewId, row] of pending.entries()) {
    if (batchPreviewIds.has(previewId)) continue;
    const ownerKey = ownerOf(row.context);
    const whoHint =
      row.context.kind === "teacher"
        ? row.context.teacher.name
        : row.context.kind === "school"
          ? row.school.name
          : null;
    touch({
      ownerKey,
      actor: row.context.kind,
      testId: row.identity.testId.trim(),
      classLevel: row.identity.classLevel,
      program: row.identity.programName || row.key.programCode || null,
      schoolName: row.school.name,
      whoHint,
      mode: "camera",
      status: "unsaved",
      previewCount: 1,
      batchId: null,
      fileName: row.fileName || null,
      pageCount: null,
      done: null,
      createdAt: Date.now() - (PREVIEW_TTL_MS - Math.max(0, row.expires - Date.now())),
    });
  }

  const labels = new Map<string, string>();
  await Promise.all(
    [...new Set([...buckets.values()].map((row) => row.ownerKey))].map(async (ownerKey) => {
      const parsed = parseOwnerKey(ownerKey);
      if (!parsed) {
        labels.set(ownerKey, ownerKey);
        return;
      }
      if (parsed.actor === "school") {
        const school = await schoolRepository.findSchoolById(parsed.id);
        labels.set(ownerKey, school?.name ?? `School ${parsed.id.slice(0, 8)}`);
        return;
      }
      if (parsed.actor === "teacher") {
        const teacher = await teacherRepository.findTeacherById(parsed.id);
        labels.set(
          ownerKey,
          teacher ? `${teacher.name} (teacher)` : `Teacher ${parsed.id.slice(0, 8)}`,
        );
        return;
      }
      if (parsed.id === "root") {
        labels.set(ownerKey, "Admin (root)");
        return;
      }
      const admin = await adminOperatorRepository.findAdminOperatorById(parsed.id);
      labels.set(ownerKey, admin ? `${admin.name} (admin)` : `Admin ${parsed.id.slice(0, 8)}`);
    }),
  );

  return [...buckets.values()]
    .map((row) => {
      const mode =
        row.mode.has("pdf") && row.mode.has("camera")
          ? ("both" as const)
          : row.mode.has("pdf")
            ? ("pdf" as const)
            : ("camera" as const);
      return {
        id: bucketKey(row.ownerKey, row.testId, row.classLevel),
        ownerKey: row.ownerKey,
        actor: row.actor,
        who: row.whoHint || labels.get(row.ownerKey) || row.ownerKey,
        schoolName: row.schoolName,
        program: row.program,
        testId: row.testId,
        classLevel: row.classLevel,
        mode,
        status: row.status,
        previewCount: row.previewCount,
        batchId: row.batchId,
        fileName: row.fileName,
        pageCount: row.pageCount,
        done: row.done,
      };
    })
    .sort((a, b) => {
      const test = a.testId.localeCompare(b.testId);
      if (test) return test;
      return a.who.localeCompare(b.who);
    });
}

/** Admin force-clear of one live OMR session (school/teacher/admin). Does not delete saved OmScan rows. */
export async function adminResetActiveOmrScan(input: {
  ownerKey: string;
  testId: string;
  classLevel?: number | null;
}) {
  purgeExpiredPdfBatches();
  const ownerKey = input.ownerKey.trim();
  const needle = input.testId.trim().toUpperCase();
  if (!ownerKey || !needle) {
    throw new AppError(400, "Choose an active OMR scan to reset");
  }
  if (!parseOwnerKey(ownerKey)) {
    throw new AppError(400, "Invalid OMR session owner");
  }

  let clearedBatches = 0;
  let clearedPreviews = 0;

  for (const [id, batch] of [...pdfBatches.entries()]) {
    if (batch.cancelled) continue;
    if (batch.owner !== ownerKey) continue;
    if (batch.testId.trim().toUpperCase() !== needle) continue;
    if (input.classLevel != null) {
      const classes = new Set<number>();
      for (const item of batch.items) {
        if (!item.previewId) continue;
        const row = getPending(item.previewId);
        if (row) classes.add(row.identity.classLevel);
      }
      if (classes.size > 0 && !classes.has(input.classLevel)) continue;
    }
    batch.cancelled = true;
    persistBatch(batch);
    void dropBatchFiles(batch);
    pdfBatches.delete(id);
    clearedBatches += 1;
  }

  for (const [previewId, row] of [...pending.entries()]) {
    if (ownerOf(row.context) !== ownerKey) continue;
    if (row.identity.testId.trim().toUpperCase() !== needle) continue;
    if (input.classLevel != null && row.identity.classLevel !== input.classLevel) continue;
    void removePendingDir(row.diskDir);
    pending.delete(previewId);
    clearedPreviews += 1;
  }

  if (clearedBatches === 0 && clearedPreviews === 0) {
    throw new AppError(404, "That OMR scan is no longer active");
  }

  const parts = [
    clearedBatches > 0
      ? `${clearedBatches} PDF batch${clearedBatches === 1 ? "" : "es"}`
      : null,
    clearedPreviews > 0
      ? `${clearedPreviews} unsaved sheet${clearedPreviews === 1 ? "" : "s"}`
      : null,
  ].filter(Boolean);

  return {
    clearedBatches,
    clearedPreviews,
    message: `OMR scan reset — cleared ${parts.join(" and ")}. Saved results were kept.`,
  };
}

/**
 * Exam pattern is set on the school class/section — OMR uses that instead of a scan-time picker.
 * Prefer the student's section; otherwise majority among sections at that class level; then whole class.
 */
async function resolveClassExamPattern(
  schoolId: string,
  classLevel: number,
  sectionId?: string | null,
): Promise<ExamPattern> {
  const fallback = defaultExamPatternForClassLevel(classLevel);
  if (sectionId) {
    const section = await sectionRepository.findSectionById(sectionId);
    if (section && section.schoolId === schoolId) {
      return parseExamPattern(section.examPattern) ?? fallback;
    }
  }
  const sections = (await sectionRepository.listSectionsBySchool(schoolId)).filter(
    (row) => row.classLevel === classLevel,
  );
  if (sections.length > 0) {
    const counts = new Map<ExamPattern, number>();
    for (const section of sections) {
      const pattern = parseExamPattern(section.examPattern) ?? fallback;
      counts.set(pattern, (counts.get(pattern) ?? 0) + 1);
    }
    let best: ExamPattern = fallback;
    let bestCount = 0;
    for (const [pattern, count] of counts) {
      if (count > bestCount) {
        best = pattern;
        bestCount = count;
      }
    }
    return best;
  }
  const whole = await schoolClassRepository.findSchoolClassByLevel(schoolId, classLevel);
  if (whole) return parseExamPattern(whole.examPattern) ?? fallback;
  return fallback;
}

export async function checkTestId(context: ScanContext, testId: string) {
  const value = testId.trim().toUpperCase();
  if (!value) throw new AppError(400, "Enter the test ID from the answer key.");
  const school = contextSchool(context);
  const enrolledPrograms = contextProgramCodes(context);
  // Drafts with no saved answers are not usable for OMR — hide them from the check.
  let keys = (
    await answerKeyRepository.findAnswerKeys({
      testId: { equals: value, mode: "insensitive" },
    })
  ).filter((key) => keyHasAnswers(key) && (!school || keyVisibleTo(key, school)));
  // School / teacher: only keys for programs this school offers (no multi-program picker).
  if (school && enrolledPrograms) {
    keys = keys.filter(
      (key) => key.schoolId === school.id || enrolledPrograms.has(key.programCode),
    );
  }
  if (!keys.length) {
    throw new AppError(
      404,
      school ? `No answer key for test ID ${value} at ${school.name}.` : `No answer key for test ID ${value}.`,
    );
  }
  const catalog = new Map((await programRepository.findPrograms()).map((program) => [program.code, program.name]));
  const toKeyRow = (key: (typeof keys)[number]) => {
    const named = programNameOf(context, key);
    const owner = key.school?.name?.trim() || "Platform";
    const section = key.section?.name?.trim();
    return {
      testNumber: key.testNumber,
      classLevel: key.classLevel,
      programCode: key.programCode,
      programName: named !== key.programCode ? named : (catalog.get(key.programCode) ?? key.programCode),
      owner,
      sectionName: section || null,
      /** What OMR will score with: a school override, or the platform key. */
      keyKind: key.schoolOverride
        ? ("school" as const)
        : key.type === SchoolType.CUSTOMIZED
          ? ("customized" as const)
          : ("platform" as const),
    };
  };
  const displayKeys = displayKeysFor(keys, school);
  // Admin program picker is platform keys only. School keys are chosen in the school picker.
  const programKeys =
    context.kind === "admin"
      ? (() => {
          const byProgram = new Map<
            string,
            {
              id: string;
              programCode: string;
              programName: string;
              classLevel: number;
              testNumber: number;
            }
          >();
          for (const key of keys) {
            if (key.schoolOverride) continue;
            const regularBase = !key.schoolId && key.type === SchoolType.REGULAR;
            const customizedBase = Boolean(key.schoolId) && key.type === SchoolType.CUSTOMIZED;
            if (!regularBase && !customizedBase) continue;
            if (byProgram.has(key.programCode)) continue;
            byProgram.set(key.programCode, {
              id: key.id,
              programCode: key.programCode,
              programName: toKeyRow(key).programName,
              classLevel: key.classLevel,
              testNumber: key.testNumber,
            });
          }
          return [...byProgram.values()].sort((a, b) => a.programName.localeCompare(b.programName));
        })()
      : [];
  // Every filled school key. Collapsing to one row per school hid section keys and
  // could leave a class-wide copy of the platform key as the only choice.
  const schoolKeys =
    context.kind === "admin"
      ? keys
          .filter(
            (key) => key.school && keyHasAnswers(key) && isSchoolOverride(key),
          )
          .map((key) => ({
            id: key.id,
            schoolId: key.school!.id,
            schoolName: key.school!.name,
            sectionId: key.sectionId,
            sectionName: key.section?.name?.trim() || null,
            classLevel: key.classLevel,
            programCode: key.programCode,
            programName: toKeyRow(key).programName,
          }))
          .sort(
            (a, b) =>
              a.schoolName.localeCompare(b.schoolName) ||
              (a.sectionName ?? "").localeCompare(b.sectionName ?? ""),
          )
      : [];
  return {
    testId: keys[0]!.testId!.trim(),
    keys: displayKeys.map(toKeyRow),
    schoolKeys,
    programKeys,
  };
}

/**
 * Accept a multi-student OMR PDF (already on disk) and start reading every page.
 * The upload returns at once; progress and finished sheets come from pdfBatchStatus.
 */
export async function registerOmrPdf(
  context: ScanContext,
  pdfPath: string,
  fileName: string,
  identity: {
    testId?: string;
    examPattern?: string;
    schoolKeyId?: string;
    answerKeyId?: string;
  } = {},
  fileSize = 0,
) {
  if (fileSize > PDF_MAX) {
    await removeOmrPath(pdfPath);
    throw new AppError(413, "PDF is too large (max 500 MB)");
  }
  if (!(identity.testId ?? "").trim()) {
    await removeOmrPath(pdfPath);
    throw new AppError(400, "Enter the test ID from the answer key before uploading");
  }
  let accepted = false;
  try {
    const { testId, keys, programKeys, schoolKeys } = await checkTestId(
      context,
      identity.testId ?? "",
    );
    const testNumber = keys[0]?.testNumber;
    if (
      testNumber != null &&
      !fileNameHasTestNumber(fileName, testNumber)
    ) {
      throw new AppError(
        400,
        `Rejected: file name must include Test ${testNumber}. This test ID is Test ${testNumber}. Upload a PDF whose name contains ${testNumber} by itself (e.g. “v school ${testNumber}.pdf” or “schoolsrk${testNumber}.pdf”). Your file “${fileName || "omr.pdf"}” does not match — a longer number like ${testNumber}6, a different number, or no number is not accepted.`,
      );
    }
    const examPattern = parseExamPattern(identity.examPattern);
    if (!examPattern) {
      throw new AppError(
        400,
        "Choose the exam pattern (Maths / Sciences / Maths Sciences, or MPCB / PCB / MPC) before uploading",
      );
    }
    const schoolKeyIdRaw =
      typeof identity.schoolKeyId === "string" ? identity.schoolKeyId.trim() : "";
    let schoolKeyId: string | null = null;
    if (context.kind === "admin" && schoolKeyIdRaw) {
      if (!UUID_RE.test(schoolKeyIdRaw)) {
        throw new AppError(400, "Select a valid school answer key.");
      }
      // Reject unknown school keys instead of silently falling back to the platform key.
      await loadSelectedSchoolKey(schoolKeyIdRaw, testId);
      schoolKeyId = schoolKeyIdRaw;
    }
    const answerKeyIdRaw =
      typeof identity.answerKeyId === "string" ? identity.answerKeyId.trim() : "";
    const answerKeyId =
      context.kind === "admin" && !schoolKeyId
        ? answerKeyIdRaw &&
          UUID_RE.test(answerKeyIdRaw) &&
          (programKeys.length === 0 || programKeys.some((row) => row.id === answerKeyIdRaw))
          ? answerKeyIdRaw
          : programKeys.length === 1
            ? programKeys[0]!.id
            : null
        : null;
    if (context.kind === "admin" && !schoolKeyId && programKeys.length > 1 && !answerKeyId) {
      throw new AppError(400, "Select which program answer key to use for this test ID.");
    }
    if (context.kind === "admin" && !schoolKeyId && programKeys.length === 0 && (schoolKeys?.length ?? 0) > 0) {
      throw new AppError(400, "Select a school answer key for this test ID.");
    }
    if (context.kind === "admin" && !schoolKeyId && answerKeyId) {
      await loadSelectedAnswerKey(answerKeyId, testId);
    }
    purgeExpiredPdfBatches();
    const owner = ownerOf(context);
    const active = [...pdfBatches.values()].find(
      (batch) => batch.owner === owner && !batch.cancelled && !batch.finished,
    );
    if (active) {
      throw new AppError(
        409,
        "A PDF is already being read for this account. Wait for it to finish, or dismiss it, then upload again.",
      );
    }
    const pageCount = await omrPdfPageCount(pdfPath);
    const batch: PdfBatch = {
      id: crypto.randomUUID(),
      owner,
      createdAt: Date.now(),
      expires: Date.now() + PDF_BATCH_TTL_MS,
      pdfPath,
      fileName: fileName || "omr.pdf",
      pageCount,
      testId,
      examPattern,
      schoolKeyId,
      answerKeyId,
      items: [],
      finished: false,
      cancelled: false,
    };
    pdfBatches.set(batch.id, batch);
    persistBatch(batch);
    accepted = true;
    void readPdfBatch(context, batch);
    return { batchId: batch.id, pageCount, testId, examPattern };
  } catch (error) {
    if (!accepted) await removeOmrPath(pdfPath);
    throw error;
  }
}

/**
 * Thumbnail for failed / duplicate PDF pages.
 * Pass `alreadyUpright` when the buffer is a prepared sheet or evaluated preview
 * (marks table on top) — do not re-warp or it destroys the table and can flip the page.
 */
async function storePdfPageThumb(
  batchId: string,
  page: number,
  jpeg: Buffer,
  options: { alreadyUpright?: boolean } = {},
) {
  const thumb = await (async () => {
    try {
      const source = options.alreadyUpright
        ? jpeg
        : await uprightOmrJpeg(jpeg, { flat: true });
      return await sharp(source)
        .resize({ width: 900, withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toBuffer();
    } catch {
      return undefined;
    }
  })();
  if (!thumb) return undefined;
  return storeBatchPageImage(batchId, page, thumb).catch(() => undefined);
}

/** Upright sheet JPEG when we cannot score (no answer key / school). */
async function failedPageDisplayJpeg(read: SheetRead): Promise<Buffer> {
  try {
    return await uprightOmrJpeg(read.jpeg, { flat: true });
  } catch {
    return read.jpeg;
  }
}

/**
 * Score answers now (marks table on the preview) and keep a pending that only needs
 * registration / walk-in binding — no second bubble read on save.
 */
async function storeNeedsIdentityPreview(input: {
  context: ScanContext;
  school: ScanSchool;
  key: ScanKey;
  read: SheetRead;
  image: Buffer;
  fileName: string;
  examPattern: ExamPattern;
  lean?: boolean;
  flat?: boolean;
  rollNo: string;
  studentName: string;
  identityError: AppError;
  details?: unknown;
}): Promise<never> {
  const { context, school, key, read, image, fileName, examPattern, lean, flat } = input;
  const score = scoreWithKey(read.answers, key, { examPattern });
  if (score.subjectScores.length === 0) {
    throw new SheetDisplayError(
      422,
      `Answer key for ${key.testId ?? "this test"} has no subjects for exam pattern ${examPattern}.`,
      await failedPageDisplayJpeg(read),
    );
  }
  const previewId = crypto.randomUUID();
  let preview = await previewImage(image, read, key.answers, score, key.keyTypeRanges);
  const raw = flat ? read.jpeg : await rawJpeg(image);
  if (lean) {
    preview = await sharp(preview)
      .resize({ width: 900, withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
  }
  const stored = await storePendingImages(previewId, {
    sheet: read.jpeg,
    raw,
    preview,
    rawSameAsSheet: flat === true,
  });
  const row: Pending = {
    expires: Date.now() + PREVIEW_TTL_MS,
    context,
    school,
    key,
    identity: {
      rollNo: input.rollNo,
      testId: key.testId ?? "",
      examDate: validDate(read.examDate) || null,
      studentName: input.studentName || read.printedName || "Unknown",
      classLevel: key.classLevel,
      sectionName: displaySectionName(null),
      programName: programNameOf(context, key),
    },
    answers: read.answers,
    flags: sheetFlags(score, read.flags),
    score,
    examPattern,
    confidence: read.confidence,
    diskDir: stored.dir,
    sheetBytes: stored.sheetBytes,
    bubbles: lean || !read.bubbles?.points.length ? undefined : read.bubbles,
    fileName: fileName || "omr.jpg",
    studentId: null,
    needsIdentity: true,
  };
  pending.set(previewId, row);
  persistPending(previewId, row);
  const baseDetails =
    input.details && typeof input.details === "object" && !Array.isArray(input.details)
      ? (input.details as Record<string, unknown>)
      : {};
  throw new SheetDisplayError(input.identityError.statusCode, input.identityError.message, preview, {
    ...baseDetails,
    code: "NEEDS_IDENTITY",
    previewId,
    rollNo: input.rollNo || undefined,
  });
}

async function rethrowWithDisplay(
  error: unknown,
  displayJpeg: Buffer,
): Promise<never> {
  if (error instanceof SheetDisplayError) throw error;
  if (error instanceof AppError) {
    throw new SheetDisplayError(error.statusCode, error.message, displayJpeg, error.details);
  }
  throw error;
}

/** Every sheet in a colliding group is a duplicate — none is kept as the “correct” OMR. */
const duplicateRollMessage = (rollNo: string, pages: number[]) => {
  const sorted = [...pages].sort((a, b) => a - b);
  const n = sorted.length;
  const pageList = sorted.join(", ");
  return `Duplicate registration number ${rollNo} — appears on ${n} sheet${n === 1 ? "" : "s"} (pages ${pageList}) — please enter the correct registration number for this sheet`;
};

/**
 * Demote a successful preview into registration recovery — keep the scored pending
 * (marks table + answers) so enter-reg only binds the student.
 */
async function demotePdfPreview(batch: PdfBatch, item: PdfBatchItem) {
  if (!item.previewId) return;
  const row = getPending(item.previewId);
  if (!row) {
    item.previewId = undefined;
    return;
  }
  row.needsIdentity = true;
  touchPending(item.previewId, row);
  if (!item.imagePath) {
    const sheetBuf =
      (await loadPendingImage(row.diskDir, "preview").catch(() => null)) ??
      (await loadPendingImage(row.diskDir, "sheet").catch(() => null)) ??
      (await loadPendingImage(row.diskDir, "raw").catch(() => null));
    if (sheetBuf) {
      item.imagePath = await storePdfPageThumb(batch.id, item.page, sheetBuf, {
        alreadyUpright: true,
      });
    }
  }
}

/** Mark every page that shares `rollNo` as a duplicate failure (all need enter-reg). */
async function markRollGroupDuplicates(batch: PdfBatch, rollNo: string, pages: number[]) {
  if (pages.length < 2) return;
  const message = duplicateRollMessage(rollNo, pages);
  const anchor = pages[0]!;
  for (const page of pages) {
    const item = batch.items.find((row) => row.page === page);
    if (!item) continue;
    await demotePdfPreview(batch, item);
    item.rollNo = rollNo;
    item.duplicateOf = page === anchor ? pages[1]! : anchor;
    item.demoted = true;
    item.error = message;
  }
}

/** After the PDF is fully read, any registration on 2+ sheets is a full duplicate group. */
async function finalizeDuplicateRolls(batch: PdfBatch) {
  const pagesByRoll = new Map<string, number[]>();
  for (const item of batch.items) {
    const roll = item.rollNo?.trim();
    if (!roll) continue;
    // Shared blank roll may appear on many different students — never flag as duplicates.
    if (studentService.isSharedBlankRoll(roll)) continue;
    // Only sheets that were read as this roll (success or already flagged duplicate).
    if (item.error && !item.demoted && !item.duplicateOf) continue;
    const list = pagesByRoll.get(roll) ?? [];
    list.push(item.page);
    pagesByRoll.set(roll, list);
  }
  for (const [rollNo, pages] of pagesByRoll) {
    if (pages.length >= 2) await markRollGroupDuplicates(batch, rollNo, pages);
  }
}

/** Reads pages one after another so live phone scans still get served between pages. */
async function readPdfBatch(context: ScanContext, batch: PdfBatch) {
  if (!batch.pdfPath) return;
  const reader = await openOmrPdf(batch.pdfPath, batch.fileName);
  /** Every page that read this registration (none is “the correct” copy). */
  const pagesByRoll = new Map<string, number[]>();
  try {
    for (let page = 1; page <= batch.pageCount && !batch.cancelled; page += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      let sheet: Awaited<ReturnType<typeof reader.render>> | null = null;
      try {
        sheet = await reader.render(page);
        // Batch test ID always wins — never OCR the sheet header for PDFs.
        const { previewId, scan } = await previewScan(context, sheet.jpeg, sheet.fileName, {
          testId: batch.testId,
          examPattern: batch.examPattern,
          schoolKeyId: batch.schoolKeyId ?? undefined,
          answerKeyId: batch.answerKeyId ?? undefined,
          flat: true,
          lean: true,
        });
        const rollNo = scan.rollNo;
        const priorPages = studentService.isSharedBlankRoll(rollNo)
          ? []
          : (pagesByRoll.get(rollNo) ?? []);
        const allPages = [...priorPages, page];
        if (!studentService.isSharedBlankRoll(rollNo)) {
          pagesByRoll.set(rollNo, allPages);
        }

        if (priorPages.length > 0) {
          // Collision: keep scored pending on this page; demote the whole group for re-bind.
          const item: PdfBatchItem = {
            page,
            previewId,
            rollNo,
            demoted: true,
            duplicateOf: priorPages[0],
            error: duplicateRollMessage(rollNo, allPages),
          };
          await demotePdfPreview(batch, item);
          batch.items.push(item);
          await markRollGroupDuplicates(batch, rollNo, allPages);
        } else {
          const row = getPending(previewId);
          if (row) touchPending(previewId, row);
          batch.items.push({ page, previewId, rollNo });
        }
      } catch (error) {
        if (!(error instanceof AppError)) logger.error({ err: error, page, batchId: batch.id }, "PDF page read failed");
        const details =
          error instanceof AppError && error.details && typeof error.details === "object"
            ? (error.details as { previewId?: string; rollNo?: string })
            : undefined;
        const previewId =
          typeof details?.previewId === "string" && /^[0-9a-f-]{36}$/i.test(details.previewId)
            ? details.previewId
            : undefined;
        let imagePath: string | undefined;
        if (error instanceof SheetDisplayError) {
          // Evaluated preview (marks table) when answers were scored before identity failed.
          imagePath = await storePdfPageThumb(batch.id, page, error.displayJpeg, {
            alreadyUpright: true,
          });
        } else if (sheet) {
          imagePath = await storePdfPageThumb(batch.id, page, sheet.jpeg);
        }
        batch.items.push({
          page,
          previewId,
          imagePath,
          rollNo: typeof details?.rollNo === "string" ? details.rollNo : undefined,
          error: error instanceof AppError ? error.message : "Could not read this page",
        });
      }
      touchBatch(batch);
    }
    if (!batch.cancelled) await finalizeDuplicateRolls(batch);
  } finally {
    batch.finished = true;
    await reader.close().catch(() => undefined);
    await removeOmrPath(batch.pdfPath);
    batch.pdfPath = null;
    if (batch.cancelled) await dropBatchFiles(batch);
    else persistBatch(batch);
  }
}

function ownPdfBatch(context: ScanContext, batchId: string) {
  purgeExpiredPdfBatches();
  const batch = getPdfBatch(batchId);
  if (!batch || batch.cancelled || batch.owner !== ownerOf(context)) {
    throw new AppError(410, "PDF batch expired. Upload the PDF again.");
  }
  touchBatch(batch);
  return batch;
}

function pdfBatchItemDto(item: PdfBatchItem) {
  const row = item.previewId ? getPending(item.previewId) : undefined;
  return {
    page: item.page,
    error: item.error,
    duplicateOf: item.duplicateOf,
    rollNo: item.rollNo,
    demoted: item.demoted,
    hasImage: Boolean(item.imagePath),
    /** Saved (or expired) sheets are no longer pending and are left out. */
    preview:
      row && item.previewId
        ? { previewId: item.previewId, scan: unsavedDto(item.previewId, row, false) }
        : undefined,
  };
}

/** Progress plus sheets finished from index `from` on, so the page only downloads new sheets. */
export function pdfBatchStatus(context: ScanContext, batchId: string, from = 0) {
  const batch = ownPdfBatch(context, batchId);
  return {
    batchId: batch.id,
    fileName: batch.fileName,
    testId: batch.testId,
    examPattern: batch.examPattern,
    pageCount: batch.pageCount,
    done: batch.items.length,
    finished: batch.finished,
    items: batch.items.slice(from).map(pdfBatchItemDto),
    // Pages demoted after the client already pulled them as successful previews.
    demotions: batch.items
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) => Boolean(item.demoted && item.error) && index < from)
      .map(({ item }) => pdfBatchItemDto(item)),
  };
}

/** The rendered page of a PDF page that could not be read. */
export async function getPdfBatchPageImage(context: ScanContext, batchId: string, page: number) {
  const batch = ownPdfBatch(context, batchId);
  const imagePath = batch.items.find((item) => item.page === page)?.imagePath;
  if (!imagePath) throw new AppError(404, `No image kept for page ${page}`);
  const data = await loadBatchPageImage(imagePath);
  return {
    data,
    fileName: downloadFileName([batch.fileName.replace(/\.pdf$/i, ""), `p${page}`], "jpg"),
  };
}

/** Latest PDF this session uploaded, so leaving the page and coming back picks it up again. */
export function activePdfBatch(context: ScanContext) {
  purgeExpiredPdfBatches();
  const owner = ownerOf(context);
  const latest = [...pdfBatches.values()]
    .filter((batch) => batch.owner === owner && !batch.cancelled)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!latest) return null;
  return {
    batchId: latest.id,
    fileName: latest.fileName,
    testId: latest.testId,
    examPattern: latest.examPattern,
    pageCount: latest.pageCount,
    done: latest.items.length,
    finished: latest.finished,
  };
}

/** Stops reading and drops sheets that were not saved. */
export function dismissPdfBatch(context: ScanContext, batchId: string) {
  const batch = ownPdfBatch(context, batchId);
  batch.cancelled = true;
  persistBatch(batch);
  // Unfinished batches are cleaned in readPdfBatch's finally (PDF still needed until the reader closes).
  if (batch.finished) void dropBatchFiles(batch);
  pdfBatches.delete(batch.id);
  return { batchId: batch.id };
}

/** Phone camera and laptop upload both enter here: sharp → OpenCV bubbles + Tesseract header → zod, then evaluate against the answer key. */
export async function previewScan(
  context: ScanContext,
  image: Buffer,
  fileName: string,
  identity: {
    rollNo?: string;
    testId?: string;
    schoolId?: string;
    /** Admin: score with this school answer key only. */
    schoolKeyId?: string;
    /** Admin: platform/program key when the same test ID spans multiple programs. */
    answerKeyId?: string;
    examPattern?: string;
    /** When set and the roll is not on the roster, save as a walk-in for the test ID's class. */
    studentName?: string;
    /** Walk-in section; omit → Section A (or whole-class when the school has no sections). */
    sectionId?: string;
    /** Walk-in class/program from PDF majority (fallback: answer key). */
    classLevel?: number;
    programCode?: string;
    flat?: boolean;
    /** Failed PDF thumb was already rotated at scan time — skip re-upright on save. */
    upright?: boolean;
    lean?: boolean;
    corners?: SheetCorners;
  } = {},
) {
  if (image.length > IMAGE_MAX) throw new AppError(413, "OMR image is too large (max 8 MB)");
  if (!identity.flat) void keepSample(image, fileName || "omr.jpg");
  const typedRoll = (identity.rollNo ?? "").replace(/\D/g, "");
  const typedTest = (identity.testId ?? "").trim();
  const walkInName = titleCase((identity.studentName ?? "").trim()).slice(0, 120);
  const walkInSectionId =
    typeof identity.sectionId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity.sectionId.trim())
      ? identity.sectionId.trim()
      : undefined;
  const walkInClassHint =
    typeof identity.classLevel === "number" &&
    Number.isInteger(identity.classLevel) &&
    identity.classLevel >= 1 &&
    identity.classLevel <= 12
      ? identity.classLevel
      : undefined;
  const walkInProgramHint =
    typeof identity.programCode === "string" && identity.programCode.trim()
      ? identity.programCode.trim().toUpperCase()
      : undefined;
  /** Client may omit this — resolved from the student's class/section after identity is known. */
  let examPattern = parseExamPattern(identity.examPattern);
  const preferredSchoolId =
    typeof identity.schoolId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity.schoolId)
      ? identity.schoolId
      : undefined;
  /** Admin OMR: school pick → that school key only; otherwise platform only. */
  const keyOptions: ResolveKeyOptions = adminKeyOptions(
    context,
    identity.schoolKeyId,
    identity.answerKeyId,
  );
  if (keyOptions.schoolKeyId && typedTest) {
    await loadSelectedSchoolKey(keyOptions.schoolKeyId, typedTest);
  }
  // Empty reg + name is allowed — shared blank is empty string (not 0000000).
  const blankWalkIn =
    Boolean(walkInName) &&
    (typedRoll.length === 0 || studentService.isSharedBlankRoll(typedRoll));
  const effectiveRoll = blankWalkIn ? "" : typedRoll;
  // Failed-page save (typed reg or empty-reg walk-in): evaluate with current test key.
  const recoverySave = Boolean(identity.flat && (/^\d{7}$/.test(effectiveRoll) || blankWalkIn));
  let sheetImage = image;
  if (recoverySave && !identity.upright) {
    // Fast 0°/180° only — failed thumbs are usually already upright from scan.
    sheetImage = await ensureUprightSource(image, { flat: true });
  }
  const read = await readQueued(sheetImage, fileName, {
    // "" = empty-reg walk-in (skip bubbles). 7 digits = typed. undefined = read bubbles.
    rollNo: blankWalkIn ? "" : /^\d{7}$/.test(effectiveRoll) ? effectiveRoll : undefined,
    testId: typedTest,
    flat: identity.flat,
    corners: recoverySave ? undefined : identity.corners,
    alreadyUpright: recoverySave,
  });
  const sessionSchool = contextSchool(context);

  type Enrolled = Awaited<ReturnType<typeof resolveStudent>>;
  let enrolled: Enrolled | null = null;
  let identityError: AppError | null = null;
  // Empty reg + name → sheet-only walk-in for this test (never enroll on the roster).
  const forceWalkIn = blankWalkIn;
  if (!forceWalkIn) {
    try {
      // Typed registration is authoritative — do not fall back to a different bubble read.
      enrolled = await resolveStudent(
        sessionSchool,
        typedRoll ? [typedRoll] : [read.rollNo, ...read.rollCandidates],
        preferredSchoolId,
      );
    } catch (error) {
      if (isNoStudentError(error) && walkInName) {
        // Continue into sheet-only walk-in below (do not create a roster student).
      } else if (error instanceof AppError) {
        identityError = error;
      } else {
        const display = await failedPageDisplayJpeg(read);
        await rethrowWithDisplay(error, display);
      }
    }
  }
  if (enrolled) enrolled = await nameUnnamedStudent(context, enrolled, walkInName);

  const school: ScanSchool | null = enrolled
    ? (sessionSchool ?? {
        id: enrolled.school.id,
        name: enrolled.school.name,
        type: "type" in enrolled.school ? (enrolled.school.type as SchoolType) : SchoolType.REGULAR,
      })
    : sessionSchool ??
      (preferredSchoolId
        ? await loadScanSchool(preferredSchoolId)
        : majoritySchoolFromPending(context));

  if (!school) {
    throw new SheetDisplayError(
      422,
      identityError?.message ?? "Pick a school to save an unregistered student.",
      await failedPageDisplayJpeg(read),
      identityError?.details,
    );
  }

  const visibleKeys = (await answerKeyRepository.findAnswerKeys({})).filter((key) => keyVisibleTo(key, school));
  const known = visibleKeys.map((key) => key.testId?.trim() ?? "").filter(Boolean);
  // Entered test ID is authoritative — never fall back to OCR guesses.
  let testId: string;
  if (typedTest) {
    testId = known.find((id) => id.toUpperCase() === typedTest.toUpperCase()) ?? "";
    if (!testId) {
      const display = await failedPageDisplayJpeg(read);
      throw new SheetDisplayError(
        422,
        `No answer key for test ID ${typedTest} at ${school.name}.`,
        display,
      );
    }
  } else if (enrolled) {
    testId = pickTestId([read.testId, ...read.testCandidates], known, [
      typedRoll,
      enrolled.rollNo,
      read.rollNo,
      ...read.rollCandidates,
    ].filter(Boolean));
    if (!testId) {
      throw new SheetDisplayError(
        422,
        "Enter the test ID from the answer key, then scan again.",
        await failedPageDisplayJpeg(read),
      );
    }
  } else if (identityError) {
    throw new SheetDisplayError(
      422,
      "Enter the test ID from the answer key, then scan again.",
      await failedPageDisplayJpeg(read),
      identityError.details,
    );
  } else {
    throw new SheetDisplayError(
      422,
      "Enter the test ID from the answer key, then scan again.",
      await failedPageDisplayJpeg(read),
    );
  }

  let key!: ScanKey;
  let identityRoll: string;
  let identityName: string;
  let identityClass: number;
  let identitySection: string;
  let identityProgram: string;
  let studentId: string | null;
  let enroll: Pending["enroll"];

  if (enrolled) {
    try {
      const resolved = await resolveKey(
        school,
        [testId],
        {
          name: enrolled.name,
          rollNo: enrolled.rollNo,
          classLevel: enrolled.classLevel,
          programCode: enrolled.program?.code ?? null,
          sectionId: enrolled.sectionId ?? enrolled.section?.id ?? null,
        },
        keyOptions,
      );
      key = resolved.key;
    } catch (error) {
      // Wrong class/program for this test — still score vs the test key; examiner rebinds reg later.
      if (error instanceof AppError) {
        identityError = error;
        enrolled = null;
      } else {
        const display = await failedPageDisplayJpeg(read);
        await rethrowWithDisplay(error, display);
      }
    }
  }

  if (enrolled) {
    identityRoll = enrolled.rollNo;
    identityName = enrolled.name || read.printedName;
    identityClass = enrolled.classLevel;
    identitySection = displaySectionName(enrolled.section?.name);
    identityProgram = enrolled.program?.name || programNameOf(context, key);
    studentId = enrolled.schoolId === school.id ? enrolled.id : null;
  } else if (walkInName.length >= 2) {
    // Empty reg allowed with name; otherwise require exactly 7 digits.
    if (
      typedRoll.length > 0 &&
      typedRoll.length !== 7 &&
      !studentService.isSharedBlankRoll(typedRoll)
    ) {
      throw new AppError(422, "Registration number must be 7 digits, or empty with a name");
    }
    const walkInRoll = effectiveRoll;
    key = await resolveWalkInKey(school, testId, keyOptions);
    // Class/program: PDF majority (client or pending), else answer key.
    const majority = majorityPlacementFromPending(context);
    const walkInClass = walkInClassHint ?? majority.classLevel ?? key.classLevel;
    const walkInProgram =
      walkInProgramHint ?? majority.programCode ?? key.programCode;
    // Schools / teachers: sheet-only for this test. Admin + real reg: enrolled on Save.
    identityRoll = walkInRoll;
    identityName = walkInName;
    identityClass = walkInClass;
    identitySection = await walkInSectionLabel(
      school.id,
      walkInProgram,
      walkInClass,
      walkInSectionId ?? null,
    );
    identityProgram = await walkInProgramLabel(walkInProgram, programNameOf(context, key));
    studentId = null;
    enrolled = null;
    if (!identityError) {
      enroll = enrollOnSave(context, walkInRoll, walkInProgram, walkInSectionId);
    }
  } else if (identityError) {
    // Score now with the test-ID key; bind registration later without re-reading bubbles.
    const evalKey = await resolveWalkInKey(school, testId, keyOptions);
    const bubbleRoll = [typedRoll, read.rollNo, ...read.rollCandidates].find((roll) =>
      /^\d{7}$/.test(roll),
    );
    // Failed sheets use the same scan-selected pattern as the rest of the batch.
    examPattern =
      examPattern ??
      (await resolveClassExamPattern(school.id, evalKey.classLevel)) ??
      "MPCB";
    await storeNeedsIdentityPreview({
      context,
      school,
      key: evalKey,
      read,
      image,
      fileName,
      examPattern,
      lean: identity.lean,
      flat: identity.flat,
      rollNo: bubbleRoll || "",
      studentName: read.printedName || "",
      identityError,
      details: identityError.details,
    });
    throw new AppError(500, "OMR identity recovery store failed");
  } else {
    throw new AppError(422, "Enter the student name");
  }

  // Always evaluate with the pattern chosen at OMR scan (batch / form).
  examPattern =
    examPattern ??
    (await resolveClassExamPattern(
      school.id,
      identityClass,
      enrolled?.sectionId ?? enrolled?.section?.id ?? null,
    )) ??
    "MPCB";

  const score = scoreWithKey(read.answers, key, { examPattern });
  if (score.subjectScores.length === 0) {
    throw new AppError(
      422,
      `Answer key for ${testId} has no subjects for exam pattern ${examPattern}.`,
    );
  }
  const previewId = crypto.randomUUID();
  let preview = await previewImage(image, read, key.answers, score, key.keyTypeRanges);
  // PDF batch pages already are flat JPEGs — reuse the same buffer instead of a second full copy.
  const raw = identity.flat ? read.jpeg : await rawJpeg(image);
  if (identity.lean) {
    preview = await sharp(preview)
      .resize({ width: 900, withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
  }
  const stored = await storePendingImages(previewId, {
    sheet: read.jpeg,
    raw,
    preview,
    rawSameAsSheet: identity.flat === true,
  });
  const row: Pending = {
    expires: Date.now() + PREVIEW_TTL_MS,
    context,
    school,
    key,
    identity: {
      rollNo: identityRoll,
      testId: key.testId ?? testId,
      examDate: validDate(read.examDate) || null,
      studentName: identityName,
      classLevel: identityClass,
      sectionName: identitySection,
      programName: identityProgram,
    },
    answers: read.answers,
    flags: sheetFlags(score, read.flags),
    score,
    examPattern,
    confidence: read.confidence,
    diskDir: stored.dir,
    sheetBytes: stored.sheetBytes,
    // Large PDF batches skip bubble maps — re-mark isn't needed for review/save.
    bubbles: identity.lean || !read.bubbles?.points.length ? undefined : read.bubbles,
    fileName: fileName || "omr.jpg",
    studentId,
    enroll,
  };
  pending.set(previewId, row);
  persistPending(previewId, row);
  return { previewId, scan: unsavedDto(previewId, row, !identity.lean) };
}

/** The uploaded photo / PDF page, or the marked copy, of a sheet that is not saved yet. */
export async function getPreviewImage(context: ScanContext, previewId: string, kind: ScanImageKind) {
  const row = getPending(previewId);
  if (!row || row.expires < Date.now() || ownerOf(row.context) !== ownerOf(context)) {
    throw new AppError(404, "Scan expired. Scan again.");
  }
  touchPending(previewId, row);
  const data = await loadPendingImage(row.diskDir, kind === "raw" ? "raw" : "preview");
  return {
    data,
    fileName: downloadFileName(
      [row.identity.studentName, row.identity.rollNo, kind === "raw" ? "omr" : "evaluated"],
      "jpg",
    ),
  };
}

export async function commitScan(
  context: ScanContext,
  previewId: string,
  options: { rollNo?: string } = {},
) {
  if (options.rollNo) await rebindPendingRoll(context, previewId, options.rollNo);
  const { scan, schoolId } = await saveScan(context, previewId);
  notifyContentChanged({ kind: "results", schoolId });
  return { scan };
}

/** Point a pending preview at another enrolled student (manual registration on review). */
async function rebindPendingRoll(context: ScanContext, previewId: string, rollNo: string) {
  const row = getPending(previewId);
  if (!row || row.expires < Date.now()) {
    if (row) void removePendingDir(row.diskDir);
    pending.delete(previewId);
    throw new AppError(410, "Scan expired. Scan again.");
  }
  if (ownerOf(row.context) !== ownerOf(context)) {
    throw new AppError(403, "This preview belongs to another session");
  }
  const clean = rollNo.replace(/\D/g, "");
  if (!/^\d{7}$/.test(clean)) {
    throw new AppError(422, "Registration number must be 7 digits");
  }
  if (clean === row.identity.rollNo && row.studentId) {
    touchPending(previewId, row);
    return;
  }
  const enrolled = await resolveStudent(row.school, [clean]);
  const pendingKeyOptions: ResolveKeyOptions = adminKeyOptions(
    row.context,
    row.key.schoolId ? row.key.id : undefined,
    row.key.schoolId ? undefined : row.key.id,
  );
  const { key } = await resolveKey(
    row.school,
    [row.identity.testId],
    {
      name: enrolled.name,
      rollNo: enrolled.rollNo,
      classLevel: enrolled.classLevel,
      programCode: enrolled.program?.code ?? null,
      sectionId: enrolled.sectionId ?? enrolled.section?.id ?? null,
    },
    pendingKeyOptions,
  );
  // Keep the scan/PDF exam pattern; re-score when the answer key changes after rebinding.
  const nextPattern = row.examPattern;
  const keyChanged = key.id !== row.key.id;
  if (keyChanged) {
    const readFlags = row.flags.filter((flag) => flag.reason !== "Un-attempted");
    if (row.bubbles) {
      const sheet = await loadPendingImage(row.diskDir, "sheet");
      const { score, image } = await evaluatedImage(sheet, row.bubbles, row.answers, key, {
        examPattern: nextPattern,
      });
      row.score = score;
      await replacePendingPreview(row.diskDir, image);
    } else {
      row.score = scoreWithKey(row.answers, key, { examPattern: nextPattern });
    }
    row.flags = sheetFlags(row.score, readFlags);
    row.key = { ...row.key, ...key };
  }
  row.identity = {
    ...row.identity,
    rollNo: enrolled.rollNo,
    studentName: enrolled.name || row.identity.studentName,
    classLevel: enrolled.classLevel,
    sectionName: displaySectionName(enrolled.section?.name),
    programName: enrolled.program?.name || row.identity.programName,
  };
  row.studentId = enrolled.schoolId === row.school.id ? enrolled.id : null;
  row.needsIdentity = false;
  touchPending(previewId, row);
}

/**
 * Bind registration / walk-in name onto an already-scored pending — does not re-read bubbles.
 */
export async function bindPendingIdentity(
  context: ScanContext,
  previewId: string,
  identity: {
    rollNo?: string;
    studentName?: string;
    schoolId?: string;
    sectionId?: string;
    classLevel?: number;
    programCode?: string;
  } = {},
) {
  const row = getPending(previewId);
  if (!row || row.expires < Date.now()) {
    if (row) void removePendingDir(row.diskDir);
    pending.delete(previewId);
    throw new AppError(410, "Scan expired. Scan again.");
  }
  if (ownerOf(row.context) !== ownerOf(context)) {
    throw new AppError(403, "This preview belongs to another session");
  }

  const typedRoll = (identity.rollNo ?? "").replace(/\D/g, "");
  const walkInName = titleCase((identity.studentName ?? "").trim()).slice(0, 120);
  const blankWalkIn =
    Boolean(walkInName) &&
    (typedRoll.length === 0 || studentService.isSharedBlankRoll(typedRoll));
  const preferredSchoolId =
    typeof identity.schoolId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity.schoolId)
      ? identity.schoolId
      : undefined;
  const walkInSectionId =
    typeof identity.sectionId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(identity.sectionId.trim())
      ? identity.sectionId.trim()
      : undefined;
  const walkInClassHint =
    typeof identity.classLevel === "number" &&
    Number.isInteger(identity.classLevel) &&
    identity.classLevel >= 1 &&
    identity.classLevel <= 12
      ? identity.classLevel
      : undefined;
  const walkInProgramHint =
    typeof identity.programCode === "string" && identity.programCode.trim()
      ? identity.programCode.trim().toUpperCase()
      : undefined;

  if (preferredSchoolId && preferredSchoolId !== row.school.id) {
    row.school = await loadScanSchool(preferredSchoolId);
  }

  type Enrolled = Awaited<ReturnType<typeof resolveStudent>>;
  let enrolled: Enrolled | null = null;
  let walkInClass = walkInClassHint;
  let walkInProgram = walkInProgramHint;

  if (blankWalkIn) {
    const majority = majorityPlacementFromPending(context);
    walkInClass = walkInClassHint ?? majority.classLevel ?? row.key.classLevel;
    walkInProgram = walkInProgramHint ?? majority.programCode ?? row.key.programCode;
  } else {
    if (!/^\d{7}$/.test(typedRoll)) {
      throw new AppError(422, "Enter the 7-digit registration number, or leave it empty with a name");
    }
    try {
      enrolled = await resolveStudent(row.school, [typedRoll], preferredSchoolId);
    } catch (error) {
      if (!isNoStudentError(error) || walkInName.length < 2) throw error;
      const majority = majorityPlacementFromPending(context);
      walkInClass = walkInClassHint ?? majority.classLevel ?? row.key.classLevel;
      walkInProgram = walkInProgramHint ?? majority.programCode ?? row.key.programCode;
    }
  }
  if (enrolled) enrolled = await nameUnnamedStudent(context, enrolled, walkInName);

  if (enrolled && enrolled.schoolId !== row.school.id) {
    row.school = {
      id: enrolled.school.id,
      name: enrolled.school.name,
      type: "type" in enrolled.school ? (enrolled.school.type as SchoolType) : SchoolType.REGULAR,
    };
  }

  const pendingKeyOptions: ResolveKeyOptions = adminKeyOptions(
    row.context,
    row.key.schoolId ? row.key.id : undefined,
    row.key.schoolId ? undefined : row.key.id,
  );

  let key: ScanKey;
  if (enrolled) {
    ({ key } = await resolveKey(
      row.school,
      [row.identity.testId],
      {
        name: enrolled.name,
        rollNo: enrolled.rollNo,
        classLevel: enrolled.classLevel,
        programCode: enrolled.program?.code ?? null,
        sectionId: enrolled.sectionId ?? enrolled.section?.id ?? null,
      },
      pendingKeyOptions,
    ));
  } else {
    key = await resolveWalkInKey(row.school, row.identity.testId, pendingKeyOptions);
  }

  // Keep the scan/PDF exam pattern after correcting registration.
  const nextPattern = row.examPattern;
  const keyChanged = key.id !== row.key.id;
  if (keyChanged) {
    const readFlags = row.flags.filter((flag) => flag.reason !== "Un-attempted");
    if (row.bubbles) {
      const sheet = await loadPendingImage(row.diskDir, "sheet");
      const { score, image } = await evaluatedImage(sheet, row.bubbles, row.answers, key, {
        examPattern: nextPattern,
      });
      row.score = score;
      await replacePendingPreview(row.diskDir, image);
    } else {
      row.score = scoreWithKey(row.answers, key, { examPattern: nextPattern });
    }
    row.flags = sheetFlags(row.score, readFlags);
    row.key = { ...row.key, ...key };
  }

  if (enrolled) {
    row.identity = {
      ...row.identity,
      rollNo: enrolled.rollNo,
      studentName: enrolled.name || walkInName || row.identity.studentName,
      classLevel: enrolled.classLevel,
      sectionName: displaySectionName(enrolled.section?.name),
      programName: enrolled.program?.name || row.identity.programName,
    };
    row.studentId = enrolled.schoolId === row.school.id ? enrolled.id : null;
    row.enroll = undefined;
  } else {
    const classLevel = walkInClass ?? row.key.classLevel;
    const programCode = walkInProgram ?? row.key.programCode;
    row.enroll = blankWalkIn
      ? undefined
      : enrollOnSave(context, typedRoll, programCode, walkInSectionId);
    row.identity = {
      ...row.identity,
      rollNo: blankWalkIn ? "" : typedRoll,
      studentName: walkInName || row.identity.studentName,
      classLevel,
      sectionName: await walkInSectionLabel(
        row.school.id,
        programCode,
        classLevel,
        walkInSectionId ?? null,
      ),
      programName: await walkInProgramLabel(programCode, row.identity.programName),
    };
    row.studentId = null;
  }
  row.needsIdentity = false;
  touchPending(previewId, row);
  return { previewId, scan: unsavedDto(previewId, row, false) };
}

/** Bind reg/name onto a failed PDF page that was already scored at scan time. */
export async function recoverPdfPage(
  context: ScanContext,
  batchId: string,
  page: number,
  identity: {
    rollNo?: string;
    studentName?: string;
    schoolId?: string;
    sectionId?: string;
    classLevel?: number;
    programCode?: string;
  },
) {
  const batch = ownPdfBatch(context, batchId);
  const item = batch.items.find((row) => row.page === page);
  if (!item) throw new AppError(404, `No page ${page} in this PDF batch`);
  if (!item.previewId) {
    throw new AppError(
      422,
      "This page has no scored OMR yet. Upload the sheet again to read the answers.",
    );
  }
  const result = await bindPendingIdentity(context, item.previewId, identity);
  item.error = undefined;
  item.demoted = undefined;
  item.duplicateOf = undefined;
  item.rollNo = result.scan.rollNo;
  touchBatch(batch);
  return result;
}

/** Most sheets "Save all" sends in one request; the page sends a big batch in chunks for progress. */
export const COMMIT_MANY_MAX = 25;

/** Saves sheets one after another (results rows are updated per sheet), reporting each one. */
export async function commitScans(context: ScanContext, previewIds: string[]) {
  const results: Array<{ previewId: string; ok: true; scan: ScanDto } | { previewId: string; ok: false; message: string }> = [];
  const schools = new Set<string>();
  /** Defer peer-rank refresh to once per test×class×school after the chunk. */
  const peerFlush = new Map<string, { testNumber: number; classLevel: number; schoolId: string }>();
  for (const previewId of previewIds) {
    try {
      const { scan, schoolId, testNumber, classLevel } = await saveScan(context, previewId, {
        skipPeerRefresh: true,
      });
      schools.add(schoolId);
      peerFlush.set(`${schoolId}:${testNumber}:${classLevel}`, { testNumber, classLevel, schoolId });
      results.push({ previewId, ok: true, scan });
    } catch (error) {
      if (!(error instanceof AppError)) logger.error({ err: error, previewId }, "OMR save failed");
      results.push({ previewId, ok: false, message: error instanceof AppError ? error.message : "Could not save this scan" });
    }
  }
  for (const { testNumber, classLevel, schoolId } of peerFlush.values()) {
    flushOmrPeerRankRefresh(testNumber, classLevel, schoolId);
  }
  for (const schoolId of schools) notifyContentChanged({ kind: "results", schoolId });
  return { results };
}

/** The key changed (an objection was accepted, or the admin edited it) after this sheet was read. */
async function useCurrentKey(row: Pending) {
  const stored = await answerKeyRepository.findAnswerKeyById(row.key.id);
  if (!stored) throw new AppError(410, "This answer key was removed. Scan again.");
  if (scoringFingerprint(stored) === scoringFingerprint(row.key)) return;
  const readFlags = row.flags.filter((flag) => flag.reason !== "Un-attempted");
  if (row.bubbles) {
    const sheet = await loadPendingImage(row.diskDir, "sheet");
    const { score, image } = await evaluatedImage(sheet, row.bubbles, row.answers, stored, {
      examPattern: row.examPattern,
    });
    row.score = score;
    await replacePendingPreview(row.diskDir, image);
  } else {
    row.score = scoreWithKey(row.answers, stored, { examPattern: row.examPattern });
  }
  row.flags = sheetFlags(row.score, readFlags);
  row.key = { ...row.key, ...stored };
}

/** Admin reg + name walk-in → a real roster student (Students page), then this sheet saves on them. */
async function enrollNewStudent(
  previewId: string,
  row: Pending,
  enroll: NonNullable<Pending["enroll"]>,
) {
  const rollNo = row.identity.rollNo;
  // A retried Save finds the student its first attempt created.
  const existing = await studentRepository.findActiveStudentInSchool(row.school.id, rollNo);
  if (existing) {
    if (
      existing.classLevel !== row.identity.classLevel ||
      existing.program.code !== enroll.programCode
    ) {
      throw new AppError(
        409,
        `Registration ${rollNo} belongs to ${existing.name} (Class ${existing.classLevel}, ${existing.program.name}). Enter the correct registration.`,
      );
    }
    row.studentId = existing.id;
  } else {
    const created = await studentService.createWalkInFromOmr({
      schoolId: row.school.id,
      name: row.identity.studentName,
      rollNo,
      programCode: enroll.programCode,
      classLevel: row.identity.classLevel,
      sectionId: enroll.sectionId,
    });
    row.studentId = created.id;
    row.identity.sectionName = created.sectionName ?? row.identity.sectionName;
  }
  row.enroll = undefined;
  touchPending(previewId, row);
}

async function saveScan(
  context: ScanContext,
  previewId: string,
  options?: { skipPeerRefresh?: boolean },
) {
  const row = getPending(previewId);
  if (!row || row.expires < Date.now()) {
    if (row) void removePendingDir(row.diskDir);
    pending.delete(previewId);
    throw new AppError(410, "Scan expired. Scan again.");
  }
  if (ownerOf(row.context) !== ownerOf(context)) {
    throw new AppError(403, "This preview belongs to another session");
  }
  if (row.needsIdentity) {
    throw new AppError(422, "Enter the registration number (or name) before saving this sheet.");
  }
  // Scan pattern must match the student's class/section exam pattern before save.
  let sectionId: string | null = !row.studentId && row.enroll ? row.enroll.sectionId : null;
  if (row.studentId) {
    const student = await studentRepository.findStudentById(row.studentId);
    sectionId = student?.sectionId ?? student?.section?.id ?? null;
  }
  await assertScanPatternMatchesClass(
    row.school.id,
    row.identity.classLevel,
    sectionId,
    row.examPattern,
  );
  if (!row.studentId && row.enroll) await enrollNewStudent(previewId, row, row.enroll);
  await useCurrentKey(row);
  const testId = row.identity.testId;
  const folder = `omr/${row.school.id}/${testId}/${row.identity.rollNo}`;
  const [sheetBuf, rawBuf, previewBuf] = await Promise.all([
    loadPendingImage(row.diskDir, "sheet"),
    loadPendingImage(row.diskDir, "raw"),
    loadPendingImage(row.diskDir, "preview"),
  ]);
  const [image, rawImage, previewImage] = await Promise.all([
    putObject(`${folder}/sheet`, sheetBuf, { fileName: "sheet.jpg", contentType: "image/jpeg" }),
    putObject(`${folder}/raw`, rawBuf, { fileName: "raw.jpg", contentType: "image/jpeg" }),
    putObject(`${folder}/evaluated`, previewBuf, { fileName: "evaluated.jpg", contentType: "image/jpeg" }),
  ]);
  const saved = await scanRepository.upsertOmScan(row.school.id, row.identity.rollNo, testId, row.identity.classLevel, {
    schoolId: row.school.id,
    studentId: row.studentId,
    studentName: row.identity.studentName,
    classLevel: row.identity.classLevel,
    sectionName: row.identity.sectionName || null,
    programName: row.identity.programName,
    answerKeyId: row.key.id,
    testId,
    rollNo: row.identity.rollNo,
    examDate: row.identity.examDate ? new Date(`${row.identity.examDate}T00:00:00Z`) : null,
    answers: row.answers as Prisma.InputJsonValue,
    flags: row.flags as Prisma.InputJsonValue,
    subjectScores: row.score.subjectScores as Prisma.InputJsonValue,
    correct: row.score.correct,
    wrong: row.score.wrong,
    blank: row.score.blank,
    total: row.score.total,
    maxTotal: row.score.maxTotal,
    confidence: row.confidence,
    fileName: row.fileName,
    fileSize: row.sheetBytes,
    image: Uint8Array.from(image),
    rawImage: Uint8Array.from(rawImage),
    previewImage: Uint8Array.from(previewImage),
    actor: context.kind,
    scannedById: context.kind === "teacher" ? context.teacher.id : null,
  });
  // OMR row is already stored — retry sheet write so a transient failure does not leave
  // the preview stuck while marks are missing from subject reports / results.
  const omrEntry = {
    schoolId: row.school.id,
    programCode: row.key.programCode,
    testId,
    testNumber: row.key.testNumber,
    classLevel: row.identity.classLevel,
    name: row.identity.studentName,
    rollNo: row.identity.rollNo,
    sectionName: row.identity.sectionName || null,
    subjects: row.score.subjectScores.map(({ subject, total, maxTotal }) => ({ subject, total, maxTotal })),
    total: row.score.total,
    maxTotal: row.score.maxTotal,
    skipPeerRefresh: options?.skipPeerRefresh === true,
  };
  let sheetError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await recordOmrResult(omrEntry);
      sheetError = undefined;
      break;
    } catch (error) {
      sheetError = error;
      logger.warn(
        { err: error, previewId, attempt, rollNo: row.identity.rollNo },
        "OMR sheet write failed — retrying",
      );
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
    }
  }
  if (sheetError) throw sheetError;
  // Name-only / blank-roll sheets: when the class sheet absorbs marks onto a unique
  // roster name, rebind this OMR onto that registration so the results OMR column shows.
  let bound = saved;
  const savedRoll = studentService.normalizeRollNo(row.identity.rollNo);
  if (!savedRoll || studentService.isSharedBlankRoll(savedRoll)) {
    const folded = row.identity.studentName.trim().toLowerCase().replace(/\s+/g, " ");
    if (folded) {
      const matches = (await studentRepository.listSchoolRoster(row.school.id)).filter(
        (student) =>
          student.classLevel === row.identity.classLevel &&
          student.program.code === row.key.programCode &&
          student.name.trim().toLowerCase().replace(/\s+/g, " ") === folded,
      );
      if (matches.length === 1) {
        const seat = matches[0]!;
        const target = await studentRepository.findActiveStudentInSchool(
          row.school.id,
          seat.rollNo,
        );
        if (target) {
          await scanRepository.rebindScanRoll(saved.id, {
            rollNo: target.rollNo,
            studentId: target.id,
            studentName: target.name,
          });
          bound = { ...saved, rollNo: target.rollNo, studentName: target.name };
        }
      }
    }
  }
  void removePendingDir(row.diskDir);
  pending.delete(previewId);
  return {
    scan: toDto(bound),
    schoolId: row.school.id,
    testNumber: row.key.testNumber,
    classLevel: row.identity.classLevel,
  };
}

function scopedSchoolId(context: ScanContext, schoolId: string) {
  const own = contextSchool(context);
  if (own && own.id !== schoolId) throw new AppError(404, "OMR not found");
  return schoolId;
}

export async function listClassScans(context: ScanContext, filter: scanRepository.ClassScanFilter) {
  const schoolId = scopedSchoolId(context, filter.schoolId);
  // Assigned rows keep marks on the roster roll; put a leftover blank/wrong-roll OMR back on that roll.
  await rebindOrphanScansForMarkedRolls({
    schoolId,
    testNumber: filter.testNumber,
    classLevel: filter.classLevel,
  });
  const rows = await scanRepository.findClassScans({ ...filter, schoolId });
  return rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() }));
}

export type ScanImageKind = "preview" | "raw";

async function pickImage(row: { image: Uint8Array; rawImage: Uint8Array | null; previewImage: Uint8Array | null }, kind: ScanImageKind) {
  const stored = (kind === "raw" ? row.rawImage : row.previewImage) ?? row.image;
  const data = await getObject(stored);
  if (!data) throw new AppError(404, "OMR image not found");
  return data;
}

export async function getScanImage(context: ScanContext, id: string, kind: ScanImageKind) {
  const own = contextSchool(context);
  const [row] = await scanRepository.findScanImages({ id, ...(own ? { schoolId: own.id } : {}) });
  if (!row) throw new AppError(404, "OMR not found");
  return {
    data: await pickImage(row, kind),
    fileName: downloadFileName(
      [row.studentName, row.rollNo, row.testId, kind === "raw" ? "omr" : "evaluated"],
      "jpg",
    ),
  };
}

/** Full saved scan (answers + key) for results / student OMR viewer — not the review page. */
export async function getScan(context: ScanContext, id: string) {
  const own = contextSchool(context);
  const rows = await scanRepository.findOmScans({ id, ...(own ? { schoolId: own.id } : {}) });
  const row = rows[0];
  if (!row) throw new AppError(404, "OMR not found");
  return toDto(row);
}

async function omrImageToPdf(image: Buffer) {
  const jpeg = await sharp(image).jpeg({ quality: 82 }).toBuffer();
  const pdf = await PDFDocument.create();
  const embedded = await pdf.embedJpg(jpeg);
  const pageWidth = 595;
  const scale = pageWidth / embedded.width;
  const page = pdf.addPage([pageWidth, embedded.height * scale]);
  page.drawImage(embedded, { x: 0, y: 0, width: pageWidth, height: embedded.height * scale });
  return Buffer.from(await pdf.save());
}

/** e.g. Br-Oxford-Class-6-A-B-scannedomrs — sections that actually have OMRs. */
function classOmrFolderName(
  schoolName: string,
  classLevel: number,
  sections: string[],
) {
  const secLabel = sections.length > 0 ? sections.join("-") : null;
  return downloadFileName(
    [schoolName, `Class-${classLevel}`, secLabel, "scannedomrs"],
    "zip",
  ).replace(/\.zip$/i, "");
}

/** One student's OMR as a single-page PDF (evaluated or original). */
export async function getScanPdf(context: ScanContext, id: string, kind: ScanImageKind) {
  const own = contextSchool(context);
  const [row] = await scanRepository.findScanImages({ id, ...(own ? { schoolId: own.id } : {}) });
  if (!row) throw new AppError(404, "OMR not found");
  return {
    data: await omrImageToPdf(await pickImage(row, kind)),
    fileName: downloadFileName(
      [row.rollNo, row.studentName, kind === "raw" ? "omr" : "evaluated"],
      "pdf",
    ),
  };
}

/**
 * Class OMR download — zip that unpacks to
 * {school}-Class-{n}-{sections-with-OMRs}-scannedomrs/ (one PDF per student).
 * Works on every browser/device (no File System Access API).
 */
export async function getClassScansPdf(
  context: ScanContext,
  filter: scanRepository.ClassScanFilter,
  kind: ScanImageKind,
) {
  const schoolId = scopedSchoolId(context, filter.schoolId);
  const rows = await scanRepository.findClassScanImages({
    ...filter,
    schoolId,
  });
  if (!rows.length) throw new AppError(404, "No OMR sheets saved for this class yet");

  const school = await schoolRepository.findSchoolById(schoolId);
  const schoolName = school?.name?.trim() || "School";
  const sections = [
    ...new Set(
      rows
        .map((row) => (row.sectionName || "").trim().toUpperCase())
        .filter(Boolean),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const folderName = classOmrFolderName(schoolName, filter.classLevel, sections);
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const folder = zip.folder(folderName);
  if (!folder) throw new AppError(500, "Could not build OMR download");

  const usedNames = new Set<string>();
  for (const row of rows) {
    let fileName = downloadFileName(
      [row.rollNo, row.studentName, kind === "raw" ? "omr" : "evaluated"],
      "pdf",
    );
    if (usedNames.has(fileName)) {
      fileName = downloadFileName(
        [row.rollNo, row.studentName, row.id.slice(0, 8), kind === "raw" ? "omr" : "evaluated"],
        "pdf",
      );
    }
    usedNames.add(fileName);
    folder.file(fileName, await omrImageToPdf(await pickImage(row, kind)));
  }

  return {
    data: Buffer.from(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })),
    fileName: `${folderName}.zip`,
  };
}

export async function listScans(context: ScanContext) {
  const where =
    context.kind === "admin"
      ? {}
      : context.kind === "school"
        ? { schoolId: context.school.id }
        : { schoolId: context.teacher.schoolId };
  const rows = await scanRepository.findOmScans(where);
  return rows.map((row) => toDto(row));
}
