import { Prisma } from "../generated/prisma/client.js";
import { SchoolType } from "../generated/prisma/enums.js";
import * as resultRepository from "../repositories/result.repository.js";
import type {
  NewResultSheet,
  ResultSetMeta,
  ResultSetSummary,
} from "../repositories/result.repository.js";
import * as schoolRepository from "../repositories/school.repository.js";
import {
  type AssignWalkInResultInput,
  type ClassResultTemplateQuery,
  type DeleteStudentResultInput,
  type ListResultSetsQuery,
  type ManualResultSheetInput,
  type ResultSetFields,
  type ResultSheetParams,
} from "../schemas/result.schema.js";
import { AppError } from "../utils/app-error.js";
import { notifyContentChanged } from "../utils/content-events.js";
import { logger } from "../utils/logger.js";
import ExcelJS from "exceljs";
import type { CellValue } from "../utils/excel.js";
import {
  columnRole,
  columnsForExamSubjects,
  foldName,
  foldRoll,
  forceSubjectPaperMaxes,
  identityCell,
  isBlankRoll,
  maxFromLabel,
  normalizeRankHeaders,
  numberCell,
  orderedPaperSubjects,
  type RankPeerTotals,
  recomputeSheet,
  remapSheetToColumns,
  sheetTotals,
  standardColumns,
  SUBJECT_PAPER_MAX,
  subjectColumn,
  withRankColumns,
} from "../utils/result-columns.js";
import * as answerKeyRepository from "../repositories/answer-key.repository.js";
import * as scanRepository from "../scan/repository.js";
import { isRegradeRunningForSchoolTest } from "../scan/regrade.js";
import { StudentStatus } from "../generated/prisma/enums.js";
import * as studentRepository from "../repositories/student.repository.js";
import * as studentService from "./student.service.js";
import { asSubjectRanges } from "../utils/answer-key-parse.js";
import { enteredTestId } from "../utils/test-id.js";
import { isUnnamedStudent } from "../utils/student-name.js";
import { titleCase } from "../utils/title-case.js";
import {
  canonicalizePaperMaxes,
  projectSheetForTeacher,
} from "../utils/result-sheet-scope.js";
import {
  resolveContentSlots,
  resultSetAccessFilter,
  resultSetVisibleToSchool,
  resultSetVisibleToTeacher,
  resultSheetClassFilter,
  type ContentActor,
  type ProgramClassSlot,
} from "./content-access.js";
import { downloadFileName } from "../utils/download-file-name.js";
import { getObject, putObject } from "./object-storage.js";
import { toSchoolRef, type SchoolAccountDto } from "./school.service.js";
import * as answerKeyService from "./answer-key.service.js";
import * as settingsService from "./settings.service.js";

const KIND = "results";

/** Soft-remove blank-roll roster clones from older name-only saves (marks stay on sheets). */
async function retireBlankRollWalkIns(schoolId: string) {
  const rows = await studentRepository.listActiveBlankRollStudents(schoolId);
  const ids = rows.filter((row) => isBlankRoll(row.rollNo)).map((row) => row.id);
  if (ids.length === 0) return;
  await studentRepository.setStudentsStatus(ids, StudentStatus.INACTIVE);
  notifyContentChanged({ kind: "students", schoolId });
}

async function assertResultsPublic() {
  const { resultsPublic } = await settingsService.getAppSettings();
  if (!resultsPublic) {
    throw new AppError(403, "Results are private. Sign in to view them.");
  }
}

type FieldIssue = { path: [string]; message: string };

const fieldError = (status: number, path: string, message: string) =>
  new AppError(status, message, [{ path: [path], message }] satisfies FieldIssue[]);

function toResultSetDto({ school, sheets, createdAt, updatedAt, publishedAt, programCode, ...rest }: ResultSetSummary) {
  return {
    ...rest,
    program: programCode,
    programCode,
    publishedAt: publishedAt?.toISOString() ?? null,
    school: { ...toSchoolRef(school), type: school.type },
    classes: sheets.map(({ updatedAt: sheetUpdatedAt, publishedAt: sheetPublishedAt, ...sheet }) => ({
      ...sheet,
      publishedAt: sheetPublishedAt?.toISOString() ?? null,
      updatedAt: sheetUpdatedAt.toISOString(),
    })),
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

/**
 * Schools save results against any enrolled catalog program.
 * Customized schools enrol in regular programs (separate answer keys live under Answer Keys).
 */
async function resolveMeta({
  schoolId,
  program,
  programName,
  testId,
  testNumber,
}: ResultSetFields): Promise<ResultSetMeta> {
  const school = await schoolRepository.findSchoolById(schoolId);
  if (!school) throw fieldError(400, "schoolId", "Select a school");

  if (program) {
    const enrolled = school.schoolPrograms.find((row) => row.program.code === program);
    if (!enrolled) {
      throw fieldError(400, "program", "This school isn't enrolled in that program");
    }
    if (school.type === SchoolType.REGULAR && enrolled.program.type === SchoolType.CUSTOMIZED) {
      throw fieldError(400, "program", "Regular schools can't use a customized program");
    }
    return {
      schoolId,
      programCode: program,
      programName: school.type === SchoolType.CUSTOMIZED ? enrolled.program.name : null,
      programKey: program,
      testId,
      testNumber,
    };
  }

  if (school.type === SchoolType.CUSTOMIZED) {
    if (!programName) throw fieldError(400, "programName", "Enter the program name");
    return {
      schoolId,
      programCode: null,
      programName,
      programKey: `custom:${programName.toLowerCase().replace(/\s+/g, " ")}`,
      testId,
      testNumber,
    };
  }

  throw fieldError(400, "program", "Select a program");
}

function duplicateTest(error: unknown, testNumber: number) {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return fieldError(
      409,
      "testNumber",
      `Test ${testNumber} results for this program already exist for this school. Edit them instead.`,
    );
  }
  return error;
}

const requireClasses = (count: number) => {
  if (count === 0) throw fieldError(400, "classes", "Upload at least one class");
};

export async function listResultSets({ limit, testNumber, type, schoolId }: ListResultSetsQuery) {
  const where: Prisma.ResultSetWhereInput = { testNumber, schoolId, ...(type && { school: { type } }) };
  const sets = (await resultRepository.findResultSets(where, limit)).map(toResultSetDto);
  if (!schoolId) return sets;

  // Folder student counts follow the school roster for that class + program, not leftover sheet rows.
  const roster = await studentRepository.listSchoolRoster(schoolId);
  return sets.map((set) => {
    const byClass = new Map<number, number>();
    for (const student of roster) {
      if (set.program && student.program.code !== set.program) continue;
      byClass.set(student.classLevel, (byClass.get(student.classLevel) ?? 0) + 1);
    }
    return {
      ...set,
      classes: set.classes.map((sheet) => ({
        ...sheet,
        rowCount: byClass.get(sheet.classLevel) ?? 0,
      })),
    };
  });
}

export async function getResultStats() {
  const [total, published] = await Promise.all([
    resultRepository.countResultSets(),
    resultRepository.countResultSets({ published: true }),
  ]);
  return { total, published };
}

/** Schools/teachers see all classes in their scope (unpublished sheets are labeled in the UI). */
function withActorSheetFilter<
  T extends { classes: { classLevel: number; published?: boolean }[] },
>(dto: T, actor?: ContentActor, contentSlots?: ProgramClassSlot[]): T {
  if (!actor) return dto;
  const allowed = resultSheetClassFilter(actor, contentSlots);
  return {
    ...dto,
    classes: dto.classes.filter((sheet) => {
      if (allowed && !allowed.includes(sheet.classLevel)) return false;
      if (actor.kind === "school" && contentSlots) {
        const programCode = dto && "programCode" in dto ? (dto as { programCode?: string | null }).programCode : null;
        if (programCode) {
          return contentSlots.some(
            (slot) => slot.programCode === programCode && slot.classLevel === sheet.classLevel,
          );
        }
      }
      return true;
    }),
  };
}

function toContentActor(actor?: ContentActor | SchoolAccountDto): ContentActor | undefined {
  if (!actor) return undefined;
  if ("kind" in actor) return actor;
  return { kind: "school", school: actor };
}

export async function getResultSet(id: string, actor?: ContentActor | SchoolAccountDto) {
  const contentActor = toContentActor(actor);
  const contentSlots = contentActor ? await resolveContentSlots(contentActor) : undefined;
  const resultSet = await resultRepository.findResultSet({
    id,
    ...(contentActor && resultSetAccessFilter(contentActor)),
  });
  if (!resultSet) throw new AppError(404, "Result not found");
  if (contentActor?.kind === "teacher" && !resultSetVisibleToTeacher(contentActor.teacher, resultSet)) {
    throw new AppError(404, "Result not found");
  }
  if (
    contentActor?.kind === "school" &&
    contentSlots &&
    !resultSetVisibleToSchool(resultSet, contentSlots, contentActor.school)
  ) {
    throw new AppError(404, "Result not found");
  }
  const dto = withActorSheetFilter(toResultSetDto(resultSet), contentActor, contentSlots);
  if (contentActor && dto.classes.length === 0) {
    throw new AppError(404, "Result not found");
  }
  return dto;
}

const RESULT_REGRADE_MESSAGE =
  "OMR re-evaluation is going on. Please visit after some time.";

/** Banner only for schools whose sheets were scored with the key being re-marked. */
export async function getResultSetRegradeStatus(id: string, actor?: ContentActor | SchoolAccountDto) {
  const dto = await getResultSet(id, actor);
  const testId = enteredTestId(dto.testId);
  const regrading = Boolean(
    testId && isRegradeRunningForSchoolTest(testId, dto.school.id),
  );
  return {
    regrading,
    testId: testId || null,
    message: regrading ? RESULT_REGRADE_MESSAGE : null,
  };
}

export async function getPublicResultSetRegradeStatus(id: string) {
  const dto = await getPublicResultSet(id);
  const testId = enteredTestId(dto.testId);
  const regrading = Boolean(
    testId && isRegradeRunningForSchoolTest(testId, dto.school.id),
  );
  return {
    regrading,
    testId: testId || null,
    message: regrading ? RESULT_REGRADE_MESSAGE : null,
  };
}

async function sheetToXlsx(classLevel: number, caption: string[], columns: string[], rows: CellValue[][]) {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(`Class ${classLevel}`);
  for (const line of caption) worksheet.addRow([line]);
  worksheet.addRow(columns);
  for (const row of rows) worksheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function findClassSheet(meta: ResultSetMeta, classLevel: number, resultSetId?: string) {
  const resultSet = await resultRepository.findResultSet(
    resultSetId
      ? { id: resultSetId }
      : { schoolId: meta.schoolId, programKey: meta.programKey, testNumber: meta.testNumber },
  );
  const sheet = resultSet
    ? await resultRepository.findResultSheet({ resultSetId: resultSet.id, classLevel })
    : null;
  return { resultSet, sheet };
}

const DEFAULT_SUBJECTS = ["MATHEMATICS", "PHYSICS", "CHEMISTRY", "BIOLOGY"].map((subject) => ({
  subject,
  maxMarks: SUBJECT_PAPER_MAX,
}));

/** Subjects set for this class in the school setup (falls back to the program's subjects). */
async function classSetupSubjects(meta: ResultSetMeta, classLevel: number) {
  const school = await schoolRepository.findSchoolById(meta.schoolId);
  const programs = school?.schoolPrograms ?? [];
  const enrolled =
    programs.find((row) =>
      meta.programCode ? row.program.code === meta.programCode : row.program.name === meta.programName,
    ) ?? (programs.length === 1 ? programs[0] : undefined);
  const setup = enrolled?.classes.find((row) => row.classLevel === classLevel)?.subjects ?? [];
  return setup.length ? setup : (enrolled?.program.subjects ?? []);
}

/**
 * Subject columns for a class table come from the school's class setup (or answer-key subjects).
 * Max marks are always 100 per subject for result entry — not question count × marks.
 */
async function classSubjects(meta: ResultSetMeta, classLevel: number) {
  const [setup, keyed] = await Promise.all([
    classSetupSubjects(meta, classLevel),
    answerKeySubjects(meta, classLevel),
  ]);
  const subjects =
    setup.length > 0
      ? setup
      : keyed.length > 0
        ? keyed.map((row) => row.subject)
        : DEFAULT_SUBJECTS.map((row) => row.subject);
  return subjects.map((subject) => ({ subject, maxMarks: SUBJECT_PAPER_MAX }));
}

function subjectCodesFromScores(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const subject = (row as { subject?: unknown }).subject;
    return typeof subject === "string" && subject.trim() ? [subject.trim().toUpperCase()] : [];
  });
}

/**
 * Prefer the exam pattern actually evaluated on OMRs for this class test
 * (PCB/MPC → 3×100=300, MPCB → 4×100=400).
 */
async function subjectsFromOmrScans(
  meta: Pick<ResultSetMeta, "schoolId" | "testNumber" | "programCode">,
  classLevel: number,
) {
  const scans = await scanRepository.findClassScanSubjectScores({
    schoolId: meta.schoolId,
    testNumber: meta.testNumber,
    classLevel,
    program: meta.programCode || undefined,
  });
  if (!scans.length) return [] as Array<{ subject: string; maxMarks: number }>;

  const counts = new Map<string, { n: number; codes: string[] }>();
  for (const scan of scans) {
    const codes = orderedPaperSubjects(subjectCodesFromScores(scan.subjectScores));
    if (!codes.length) continue;
    const key = codes.join("|");
    const prev = counts.get(key);
    counts.set(key, { n: (prev?.n ?? 0) + 1, codes });
  }
  let best: { n: number; codes: string[] } | null = null;
  for (const row of counts.values()) {
    if (!best || row.n > best.n || (row.n === best.n && row.codes.length > best.codes.length)) {
      best = row;
    }
  }
  if (!best?.codes.length) return [];
  return best.codes.map((subject) => ({ subject, maxMarks: SUBJECT_PAPER_MAX }));
}

/**
 * Subjects and max marks from this class's answer key, else the closest key of the same program
 * (same test, then any test), else the standard four-subject paper.
 */
function isPlaceholderTestId(value: string | null | undefined) {
  const id = value?.trim() ?? "";
  return !id || id === "-" || /^T-\d+$/i.test(id);
}

/** Best matching answer key for this school / program / test / class. */
async function findMatchingAnswerKey(meta: ResultSetMeta, classLevel: number) {
  const keys = meta.programCode
    ? await answerKeyRepository.findAnswerKeys({
        programCode: meta.programCode,
        testNumber: meta.testNumber,
        OR: [{ type: SchoolType.REGULAR }, { schoolId: meta.schoolId }],
      })
    : await answerKeyRepository.findAnswerKeys({
        schoolId: meta.schoolId,
        testNumber: meta.testNumber,
      });
  const score = (key: (typeof keys)[number]) =>
    (key.classLevel === classLevel ? 8 : 0) +
    (key.schoolOverride ? 4 : 0) +
    (key.school?.id === meta.schoolId ? 2 : 0) +
    (enteredTestId(key.testId) ? 1 : 0) -
    Math.abs(key.classLevel - classLevel) * 0.01;
  return [...keys].sort((a, b) => score(b) - score(a))[0] ?? null;
}

async function answerKeySubjects(meta: ResultSetMeta, classLevel: number) {
  const key = await findMatchingAnswerKey(meta, classLevel);
  if (!key || asSubjectRanges(key.subjectRanges).length === 0) return DEFAULT_SUBJECTS;
  return asSubjectRanges(key.subjectRanges).map((range) => ({
    subject: range.subject,
    maxMarks: range.maxMarks || (range.to - range.from + 1) * key.correctMarks,
  }));
}

/** Prefer OMR / stored IDs; fall back to the answer key for this class test. */
async function resolveClassTestId(
  meta: ResultSetMeta,
  classLevel: number,
  preferred?: string | null,
) {
  const candidates = [preferred, meta.testId];
  for (const candidate of candidates) {
    const id = enteredTestId(candidate);
    if (id && !isPlaceholderTestId(id)) return id;
  }
  const fromScan = (
    await scanRepository.findClassScans({
      schoolId: meta.schoolId,
      testNumber: meta.testNumber,
      classLevel,
      program: meta.programCode || undefined,
    })
  )
    .map((scan) => enteredTestId(scan.testId))
    .find((id) => id && !isPlaceholderTestId(id));
  if (fromScan) return fromScan;
  const key = await findMatchingAnswerKey(meta, classLevel);
  return enteredTestId(key?.testId) || "";
}

const defaultCaption = (classLevel: number, testNumber: number, testId?: string) => {
  const id = testId?.trim();
  return id
    ? [`Class ${classLevel} · Test ${testNumber} · ${id}`]
    : [`Class ${classLevel} · Test ${testNumber}`];
};

function resultSheetDownloadName(
  meta: Pick<ResultSetMeta, "programCode" | "programName" | "testId" | "testNumber"> & {
    schoolName?: string | null;
  },
  classLevel: number,
) {
  return downloadFileName(
    [
      meta.schoolName,
      meta.programName ?? meta.programCode,
      `Class-${classLevel}`,
      `Test-${meta.testNumber}`,
      meta.testId,
      "results",
    ],
    "xlsx",
  );
}

/** Peer totals for class rank (same school) and overall rank (all schools). */
async function peerTotalsFor(
  testNumber: number,
  classLevel: number,
  schoolId: string,
  excludeResultSetId?: string | null,
): Promise<RankPeerTotals> {
  const sheets = await resultRepository.listSheetsForTestClass(testNumber, classLevel);
  const otherClassTotals: Array<number | null> = [];
  const otherOverallTotals: Array<number | null> = [];
  for (const sheet of sheets) {
    if (excludeResultSetId && sheet.resultSet.id === excludeResultSetId) continue;
    const totals = sheetTotals(
      sheet.columns as string[],
      sheet.rows.map(({ values }) => values as CellValue[]),
    );
    otherOverallTotals.push(...totals);
    if (sheet.resultSet.schoolId === schoolId) otherClassTotals.push(...totals);
  }
  return { otherClassTotals, otherOverallTotals };
}

/**
 * Rebuild overall/class ranks for peer school sheets on this test + class.
 * Never rewrites `excludeSchoolId` — that school already ranked itself on save, and
 * rewriting it from a stale snapshot during Save all wipes marks (lost update).
 */
async function refreshPeerRanks(
  testNumber: number,
  classLevel: number,
  excludeSchoolId?: string,
) {
  const sheets = await resultRepository.listSheetsForTestClass(testNumber, classLevel);
  const peersOnly = excludeSchoolId
    ? sheets.filter((sheet) => sheet.resultSet.schoolId !== excludeSchoolId)
    : sheets;
  if (peersOnly.length === 0) return;
  const schools = new Set<string>();
  for (const sheet of peersOnly) {
    const columns = sheet.columns as string[];
    const rows = sheet.rows.map(({ values }) => values as CellValue[]);
    const peers = await peerTotalsFor(
      testNumber,
      classLevel,
      sheet.resultSet.schoolId,
      sheet.resultSet.id,
    );
    const ranked = withRankColumns(columns, rows, classLevel, peers);
    const meta: ResultSetMeta = {
      schoolId: sheet.resultSet.schoolId,
      programCode: sheet.resultSet.programCode,
      programName: sheet.resultSet.programName,
      programKey: sheet.resultSet.programKey,
      testId: sheet.resultSet.testId,
      testNumber: sheet.resultSet.testNumber,
    };
    await writeClassSheet(
      meta,
      sheet.resultSet.id,
      classLevel,
      sheet.caption,
      ranked.columns,
      ranked.rows,
      sheet.fileName,
      sheet.published,
      { skipPeerRefresh: true },
    );
    schools.add(sheet.resultSet.schoolId);
  }
  for (const schoolId of schools) {
    notifyContentChanged({ kind: KIND, schoolId });
  }
}

/** Coalesce peer-rank rebuilds so Save all does not stack one Excel wave per sheet. */
const peerRankRunning = new Map<string, { excludeSchoolId?: string }>();
const peerRankRerun = new Map<string, { excludeSchoolId?: string }>();

function peerRankJobKey(testNumber: number, classLevel: number) {
  return `${testNumber}:${classLevel}`;
}

/** Fire-and-forget: update other schools' ranks; never rewrite the school that just saved. */
function schedulePeerRankRefresh(
  testNumber: number,
  classLevel: number,
  excludeSchoolId?: string,
) {
  const key = peerRankJobKey(testNumber, classLevel);
  if (peerRankRunning.has(key)) {
    peerRankRerun.set(key, { excludeSchoolId });
    return;
  }
  peerRankRunning.set(key, { excludeSchoolId });
  void (async () => {
    try {
      do {
        const opts = peerRankRerun.get(key) ?? peerRankRunning.get(key);
        peerRankRerun.delete(key);
        await refreshPeerRanks(testNumber, classLevel, opts?.excludeSchoolId);
      } while (peerRankRerun.has(key));
    } catch (error) {
      logger.error({ err: error, testNumber, classLevel }, "Background peer-rank refresh failed");
    } finally {
      peerRankRunning.delete(key);
    }
  })();
}

async function writeClassSheet(
  meta: ResultSetMeta,
  existingId: string | null,
  classLevel: number,
  caption: string[],
  columns: string[],
  rows: CellValue[][],
  fileName?: string,
  /** Keep this published state instead of the auto-publish setting (e.g. when removing a row). */
  keepPublished?: boolean,
  options?: { skipPeerRefresh?: boolean },
) {
  const peers = await peerTotalsFor(meta.testNumber, classLevel, meta.schoolId, existingId);
  const ranked = withRankColumns(columns, rows, classLevel, peers);
  const school = await schoolRepository.findSchoolById(meta.schoolId);
  const resolvedName = fileName ?? resultSheetDownloadName({ ...meta, schoolName: school?.name }, classLevel);
  const xlsx = await sheetToXlsx(classLevel, caption, ranked.columns, ranked.rows);
  const stored = await putObject(`results/${meta.schoolId}/test-${meta.testNumber}/class-${classLevel}`, xlsx, {
    fileName: resolvedName,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  // New/updated class results publish by default (settings can turn this off).
  const { resultsAutoPublish } = await settingsService.getAppSettings();
  const publish = keepPublished ?? resultsAutoPublish;
  const sheet: NewResultSheet = {
    classLevel,
    fileName: resolvedName,
    fileSize: xlsx.length,
    data: new Uint8Array(stored),
    caption,
    columns: ranked.columns,
    rows: ranked.rows,
    published: publish,
    publishedAt: publish ? new Date() : null,
  };
  try {
    let resultSet = existingId
      ? await resultRepository.updateResultSet(existingId, meta, [sheet], [], requireClasses)
      : await resultRepository.createResultSet(meta, [sheet]);
    // Sync set-level published from sheets (rewrite replaces the class sheet).
    const synced = await resultRepository.setResultSheetPublished(
      resultSet.id,
      classLevel,
      publish,
    );
    if (synced) resultSet = synced;
    if (!options?.skipPeerRefresh) {
      // Peer school Excels only — never rewrite this school (Save all race).
      schedulePeerRankRefresh(meta.testNumber, classLevel, meta.schoolId);
    }
    notifyContentChanged({ kind: KIND, schoolId: resultSet.school.id, adminOnly: !resultSet.published });
    return resultSet;
  } catch (error) {
    throw duplicateTest(error, meta.testNumber);
  }
}

/**
 * Columns for the admin class table: OMR exam pattern when scans exist, else the saved sheet,
 * else school/answer-key subjects. Totals are 100 × subject count (300 or 400).
 */
export async function getClassResultTemplate(query: ClassResultTemplateQuery) {
  const meta = await resolveMeta({ ...query, testId: "-", removeClasses: [] });
  const { resultSet, sheet } = await findClassSheet(meta, query.classLevel);
  const testId = await resolveClassTestId(meta, query.classLevel, resultSet?.testId);
  const saved = (sheet?.columns as string[] | undefined) ?? [];
  const savedRows = sheet ? sheet.rows.map(({ values }) => values as CellValue[]) : [];
  // Enter board merges every local program — overall peers are other schools only.
  const otherSchoolSheets = (
    await resultRepository.listSheetsForTestClass(meta.testNumber, query.classLevel)
  ).filter((row) => row.resultSet.schoolId !== meta.schoolId);
  const otherOverallTotals = otherSchoolSheets.flatMap((row) =>
    sheetTotals(
      row.columns as string[],
      row.rows.map(({ values }) => values as CellValue[]),
    ),
  );
  const rankPeers: RankPeerTotals = {
    otherClassTotals: [],
    otherOverallTotals,
  };
  const omrSubjects = await subjectsFromOmrScans(meta, query.classLevel);
  if (omrSubjects.length) {
    const columns =
      columnsForExamSubjects(
        omrSubjects.map((row) => row.subject),
        { oldColumns: saved, rows: savedRows },
      ) ?? standardColumns(omrSubjects);
    return {
      columns: withRankColumns(columns, [], query.classLevel).columns,
      testId,
      rankPeers,
    };
  }
  const hasSubjects = saved.some((label) => columnRole(label) === "subject");
  if (saved.length && hasSubjects) {
    return {
      columns: withRankColumns(forceSubjectPaperMaxes(saved), [], query.classLevel).columns,
      testId,
      rankPeers,
    };
  }
  return {
    columns: standardColumns(await classSubjects(meta, query.classLevel)),
    testId,
    rankPeers,
  };
}

function assertWithinMax(columns: string[], rows: CellValue[][]) {
  const nameCol = columns.map(columnRole).indexOf("name");
  columns.forEach((label, index) => {
    const role = columnRole(label);
    if (role !== "subject" && role !== "total") return;
    const text = rows.find((row) => {
      const cell = row[index];
      return cell != null && cell !== "" && numberCell(cell) == null;
    });
    if (text) {
      const who = nameCol >= 0 ? ` for ${String(text[nameCol] ?? "")}` : "";
      throw fieldError(400, "rows", `${label}${who} must be a number`);
    }
    const max = maxFromLabel(label);
    if (max == null) return;
    const over = rows.find((row) => (numberCell(row[index]) ?? 0) > max);
    if (over) {
      const who = nameCol >= 0 ? ` for ${String(over[nameCol] ?? "")}` : "";
      throw fieldError(400, "rows", `${label}${who} is more than the max of ${max}`);
    }
  });
}

/** Saves the admin class table; student rows are the school roster for this class. */
export async function saveManualResultSheet(input: ManualResultSheetInput) {
  const draftMeta = await resolveMeta({ ...input, removeClasses: [] });
  const { resultSet, sheet } = await findClassSheet(draftMeta, input.classLevel, input.resultSetId);
  const testId =
    (await resolveClassTestId(draftMeta, input.classLevel, input.testId || resultSet?.testId)) ||
    input.testId;
  const meta = { ...draftMeta, testId };
  const columns = forceSubjectPaperMaxes(input.columns);
  const filled = input.rows.filter((row) => row.some((cell) => cell !== null && cell !== ""));
  assertWithinMax(columns, filled);
  // Drop blank-roll roster clones from older name-only saves (marks stay on this sheet as walk-ins).
  await retireBlankRollWalkIns(meta.schoolId);
  // Keep each program’s sheet to that program’s students (two sections / two programs → two sets).
  const roster = (await studentRepository.listSchoolRoster(meta.schoolId)).filter(
    (student) => !meta.programCode || student.program.code === meta.programCode,
  );
  const peers = await peerTotalsFor(
    meta.testNumber,
    input.classLevel,
    meta.schoolId,
    resultSet?.id ?? null,
  );
  const rows = projectSheetOntoRoster(
    columns,
    filled,
    roster.map((student) => ({
      rollNo: student.rollNo,
      name: student.name,
      classLevel: student.classLevel,
      sectionName: student.section?.name ?? null,
    })),
    input.classLevel,
    peers,
  );
  const caption = sheet?.caption.length
    ? sheet.caption
    : defaultCaption(input.classLevel, input.testNumber, testId);
  return toResultSetDto(
    await writeClassSheet(meta, resultSet?.id ?? null, input.classLevel, caption, columns, rows),
  );
}

export type OmrResultEntry = {
  schoolId: string;
  programCode: string;
  testId: string;
  testNumber: number;
  classLevel: number;
  name: string;
  rollNo: string;
  sectionName: string | null;
  subjects: Array<{ subject: string; total: number; maxTotal: number }>;
  total: number;
  maxTotal: number;
  /** Save-all: skip per-sheet peer refresh; caller schedules once at the end. */
  skipPeerRefresh?: boolean;
};

/** Serialize OMR → sheet writes per class so Save all / peer refresh cannot lose marks. */
const omrSheetLocks = new Map<string, Promise<unknown>>();

function withOmrSheetLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = omrSheetLocks.get(key) ?? Promise.resolve();
  const next = previous.then(run, run);
  omrSheetLocks.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

/** Adds or replaces one student's OMR score in the class sheet of the matching result set. */
export async function recordOmrResult(entry: OmrResultEntry) {
  const lockKey = `${entry.schoolId}:${entry.testNumber}:${entry.classLevel}:${entry.programCode}`;
  return withOmrSheetLock(lockKey, () => recordOmrResultLocked(entry));
}

async function recordOmrResultLocked(entry: OmrResultEntry) {
  const meta = await resolveMeta({
    schoolId: entry.schoolId,
    program: entry.programCode,
    testId: entry.testId,
    testNumber: entry.testNumber,
    removeClasses: [],
  });

  // Blank roll is shared across many students — never treat it as a roster lookup key.
  const entryRoll = foldRoll(entry.rollNo);
  const foldedName = foldName(entry.name);
  // Older name-only OMR saves enrolled blank-roll students — pull them off the roster.
  await retireBlankRollWalkIns(entry.schoolId);
  const programRoster = (await studentRepository.listSchoolRoster(entry.schoolId)).filter(
    (student) =>
      student.classLevel === entry.classLevel &&
      (!meta.programCode || student.program.code === meta.programCode),
  );

  // Registered in another class — never write a walk-in clone into this sheet.
  if (entryRoll) {
    const elsewhere = await studentRepository.findActiveStudentInSchool(
      entry.schoolId,
      entry.rollNo,
    );
    if (elsewhere && elsewhere.classLevel !== entry.classLevel) return null;
  }

  let onRoster = entryRoll
    ? programRoster.find((student) => foldRoll(student.rollNo) === entryRoll) ?? null
    : null;
  // Wrong (non-blank) OMR roll + unique name → bind to that roster student.
  // Blank roll stays a walk-in on THIS test only — never merge onto the roster or the
  // name would show on every test’s class list under their real registration.
  if (!onRoster && entryRoll && foldedName) {
    const byName = programRoster.filter((student) => foldName(student.name) === foldedName);
    if (byName.length === 1) onRoster = byName[0]!;
  }

  const { resultSet, sheet } = await findClassSheet(meta, entry.classLevel);
  const savedColumns = (sheet?.columns as string[] | undefined) ?? [];
  const savedRows = sheet ? sheet.rows.map(({ values }) => values as CellValue[]) : [];
  // Size the table to this OMR’s exam pattern (PCB/MPC → 300M, MPCB → 400M), keeping
  // any subject that already has marks so a mixed class is not truncated.
  const columns =
    columnsForExamSubjects(
      entry.subjects.map((row) => row.subject),
      { oldColumns: savedColumns, rows: savedRows },
    ) ??
    standardColumns(entry.subjects.map((row) => ({ subject: row.subject, maxMarks: SUBJECT_PAPER_MAX })));
  const roles = columns.map(columnRole);
  const rows = remapSheetToColumns(savedColumns, columns, savedRows);

  const who = onRoster
    ? {
        rollNo: onRoster.rollNo,
        name: onRoster.name,
        classLevel: onRoster.classLevel,
        sectionName: onRoster.section?.name ?? entry.sectionName,
      }
    : {
        rollNo: entry.rollNo,
        name: entry.name,
        classLevel: entry.classLevel,
        sectionName: entry.sectionName,
      };

  const rollCol = roles.indexOf("roll");
  const nameCol = roles.indexOf("name");
  const boundRoll = foldRoll(who.rollNo);
  // Prefer roll match; blank / unknown roll reuses an existing same-name walk-in so OMR
  // retries don’t append the same candidate many times.
  let at =
    rollCol >= 0 && boundRoll
      ? rows.findIndex((row) => foldRoll(row[rollCol]) === boundRoll)
      : -1;
  if (at < 0 && rollCol >= 0 && entryRoll && entryRoll !== boundRoll) {
    at = rows.findIndex((row) => foldRoll(row[rollCol]) === entryRoll);
  }
  if (at < 0 && nameCol >= 0 && foldedName) {
    at = rows.findIndex((row) => {
      if (foldName(row[nameCol]) !== foldedName) return false;
      const rowRoll = rollCol >= 0 ? foldRoll(row[rollCol]) : "";
      return !boundRoll || !rowRoll || rowRoll === boundRoll || rowRoll === entryRoll;
    });
  }
  const row: CellValue[] = at >= 0 ? columns.map((_, index) => rows[at]![index] ?? null) : columns.map(() => null);
  roles.forEach((role, index) => {
    const value = identityCell(role, who);
    if (value !== undefined) row[index] = value;
  });
  // Clear subject cells first so a narrower exam pattern (e.g. PCB) drops Maths
  // instead of keeping a stale mark from a previous scan.
  for (let index = 0; index < roles.length; index += 1) {
    if (roles[index] === "subject") row[index] = null;
  }
  let matchedSubjects = 0;
  for (const subject of entry.subjects) {
    const index = subjectColumn(columns, subject.subject);
    if (index < 0) continue;
    row[index] = subject.total;
    matchedSubjects += 1;
  }
  const totalCol = roles.indexOf("total");
  if (totalCol >= 0 && matchedSubjects === 0) row[totalCol] = entry.total;
  if (at >= 0) rows[at] = row;
  else rows.push(row);

  const projected = projectSheetOntoRoster(
    columns,
    rows,
    programRoster.map((student) => ({
      rollNo: student.rollNo,
      name: student.name,
      classLevel: student.classLevel,
      sectionName: student.section?.name ?? null,
    })),
    entry.classLevel,
  );

  // Prefer the test ID this OMR was evaluated against so key updates stay in sync.
  const evaluatedTestId =
    (await resolveClassTestId(meta, entry.classLevel, entry.testId || resultSet?.testId)) ||
    entry.testId.trim() ||
    resultSet?.testId ||
    `T-${entry.testNumber}`;
  const caption = sheet?.caption.length
    ? sheet.caption
    : defaultCaption(entry.classLevel, entry.testNumber, evaluatedTestId);
  return writeClassSheet(
    { ...meta, testId: evaluatedTestId },
    resultSet?.id ?? null,
    entry.classLevel,
    caption,
    columns,
    projected,
    undefined,
    undefined,
    { skipPeerRefresh: entry.skipPeerRefresh === true },
  );
}

/** Call after a Save-all chunk so other schools' ranks update once, not per sheet. */
export function flushOmrPeerRankRefresh(
  testNumber: number,
  classLevel: number,
  excludeSchoolId: string,
) {
  schedulePeerRankRefresh(testNumber, classLevel, excludeSchoolId);
}

export async function deleteResultSet(id: string) {
  const existing = await resultRepository.findResultSet({ id });
  if (existing) {
    await scanRepository.deleteTestScans({
      schoolId: existing.school.id,
      testNumber: existing.testNumber,
      program: existing.programCode || undefined,
    });
  }
  const { schoolId, published } = await resultRepository.deleteResultSet(id);
  notifyContentChanged({ kind: KIND, schoolId, adminOnly: !published });
}

/** Remove one class sheet; deletes the parent set when that was the last class. */
export async function deleteResultSheet(id: string, classLevel: number) {
  const set = await resultRepository.findResultSet({ id });
  if (!set) throw new AppError(404, "Result not found");
  const sheet = await resultRepository.findResultSheet({ resultSetId: id, classLevel });
  if (!sheet) throw new AppError(404, "Class result not found");
  await scanRepository.deleteClassScans({
    schoolId: set.school.id,
    testNumber: set.testNumber,
    classLevel,
    program: set.programCode || undefined,
  });
  const removed = await resultRepository.deleteClassSheetOrSet(id, classLevel);
  notifyContentChanged({
    kind: KIND,
    schoolId: set.school.id,
    adminOnly: !(set.published || removed.published),
  });
}

function rowHasMarks(row: CellValue[], roles: ReturnType<typeof columnRole>[]) {
  return roles.some(
    (role, index) =>
      (role === "subject" || role === "total") && numberCell(row[index]) != null,
  );
}

type ClassScanMatch = {
  id: string;
  rollNo: string;
  studentName: string;
  updatedAt: Date;
};

/** Same identity rules as the results OMR column: folded roll, or blank roll + folded name. */
async function findScanForWalkInAssign(filter: {
  schoolId: string;
  testNumber: number;
  classLevel: number;
  sourceRoll: string;
  sourceName: string;
  matchIndex: number;
}): Promise<ClassScanMatch | undefined> {
  const scans = await scanRepository.findClassScans({
    schoolId: filter.schoolId,
    testNumber: filter.testNumber,
    classLevel: filter.classLevel,
  });
  const newestFirst = scans.slice().sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const sourceName = foldName(filter.sourceName);
  const byRoll = filter.sourceRoll
    ? newestFirst.filter((scan) => foldRoll(scan.rollNo) === filter.sourceRoll)
    : [];
  const byBlankName = newestFirst.filter(
    (scan) => !foldRoll(scan.rollNo) && foldName(scan.studentName) === sourceName,
  );
  const matches = byRoll.length > 0 ? byRoll : byBlankName;
  return matches[filter.matchIndex] ?? matches[0];
}

/**
 * After Assign, a roster roll can already have marks while its OMR still has the
 * old blank/wrong roll. Rebind that orphan scan so View OMR and rank cards find it.
 * Only runs when the sheet already stores marks on the roster registration.
 */
export async function rebindOrphanScansForMarkedRolls(filter: {
  schoolId: string;
  testNumber: number;
  classLevel: number;
}) {
  const roster = (
    await studentRepository.listSchoolRoster(filter.schoolId, { classLevel: filter.classLevel })
  ).filter((student) => foldRoll(student.rollNo));
  if (roster.length === 0) return;

  const rosterByRoll = new Map(roster.map((student) => [foldRoll(student.rollNo), student]));
  const sheets = await resultRepository.listSheetsForTestClass(filter.testNumber, filter.classLevel);
  const markedRolls = new Set<string>();
  const totalsByRoll = new Map<string, number>();
  for (const sheet of sheets) {
    if (sheet.resultSet.schoolId !== filter.schoolId) continue;
    const columns = (sheet.columns as string[]) ?? [];
    const roles = columns.map(columnRole);
    const rollCol = roles.indexOf("roll");
    const totalCol = roles.indexOf("total");
    if (rollCol < 0) continue;
    for (const row of sheet.rows) {
      const values = row.values as CellValue[];
      const roll = foldRoll(values[rollCol]);
      if (roll && rosterByRoll.has(roll) && rowHasMarks(values, roles)) {
        markedRolls.add(roll);
        const total = totalCol >= 0 ? numberCell(values[totalCol]) : null;
        if (total != null) totalsByRoll.set(roll, total);
      }
    }
  }
  if (markedRolls.size === 0) return;

  const scans = await scanRepository.findClassScans({
    schoolId: filter.schoolId,
    testNumber: filter.testNumber,
    classLevel: filter.classLevel,
  });
  const boundRolls = new Set(scans.map((scan) => foldRoll(scan.rollNo)).filter(Boolean));
  const missing = [...markedRolls].filter((roll) => !boundRolls.has(roll));
  if (missing.length === 0) return;

  const orphans = scans.filter((scan) => {
    const roll = foldRoll(scan.rollNo);
    return !roll || !rosterByRoll.has(roll);
  });
  if (orphans.length === 0) return;

  const used = new Set<string>();
  for (const roll of missing) {
    const student = rosterByRoll.get(roll);
    if (!student) continue;
    const name = foldName(student.name);
    const unused = orphans.filter((scan) => !used.has(scan.id));
    const named = unused.filter((scan) => foldName(scan.studentName) === name);
    const total = totalsByRoll.get(roll);
    const byTotal =
      total == null
        ? []
        : unused.filter((scan) => Math.abs(scan.total - total) < 0.001);
    const pick =
      named.length === 1
        ? named[0]
        : byTotal.length === 1
          ? byTotal[0]
          : missing.length === 1 && unused.length === 1
            ? unused[0]
            : undefined;
    if (!pick) continue;
    used.add(pick.id);
    try {
      await scanRepository.rebindScanRoll(pick.id, {
        rollNo: student.rollNo,
        studentId: student.id,
        studentName: student.name,
        sectionName: student.section?.name ?? null,
      });
      boundRolls.add(roll);
    } catch (error) {
      logger.warn({ err: error, scanId: pick.id, roll }, "Could not rebind OMR after Assign");
    }
  }
}

/**
 * A roster student saved with only a registration just got a name from OMR scan.
 * Rewrite every class sheet that shows the old name ("Unknown" / the reg) and pull a
 * same-name, name-only row onto that registration; its OMR follows via rebind.
 */
export async function applyStudentNameToResults(
  schoolId: string,
  student: { rollNo: string; name: string; classLevel: number; programCode: string | null },
) {
  const roll = foldRoll(student.rollNo);
  const name = foldName(student.name);
  if (!roll || !name) return;

  const sheets = (await resultRepository.listSchoolSheetsWithRows(schoolId)).filter(
    (sheet) =>
      sheet.classLevel === student.classLevel &&
      (!sheet.resultSet.programCode ||
        !student.programCode ||
        sheet.resultSet.programCode === student.programCode),
  );
  const touchedTests = new Set<number>();
  for (const listed of sheets) {
    const { resultSet } = listed;
    const lockKey = `${schoolId}:${resultSet.testNumber}:${listed.classLevel}:${resultSet.programCode}`;
    const changed = await withOmrSheetLock(lockKey, async () => {
      const sheet = await resultRepository.findResultSheet({
        resultSetId: resultSet.id,
        classLevel: listed.classLevel,
      });
      if (!sheet) return false;
      const columns = (sheet.columns as string[]) ?? [];
      const roles = columns.map(columnRole);
      const rollCol = roles.indexOf("roll");
      const nameCol = roles.indexOf("name");
      if (rollCol < 0 || nameCol < 0) return false;
      const rows = sheet.rows.map(({ values }) => values as CellValue[]);
      const stale = rows.some(
        (row) =>
          (foldRoll(row[rollCol]) === roll && foldName(row[nameCol]) !== name) ||
          (!foldRoll(row[rollCol]) && foldName(row[nameCol]) === name),
      );
      if (!stale) return false;

      const roster = (await studentRepository.listSchoolRoster(schoolId)).filter(
        (row) => !resultSet.programCode || row.program.code === resultSet.programCode,
      );
      const projected = projectSheetOntoRoster(
        columns,
        rows,
        roster.map((row) => ({
          rollNo: row.rollNo,
          name: row.name,
          classLevel: row.classLevel,
          sectionName: row.section?.name ?? null,
        })),
        listed.classLevel,
      );
      await writeClassSheet(
        {
          schoolId,
          programCode: resultSet.programCode,
          programName: resultSet.programName,
          programKey: resultSet.programKey,
          testId: resultSet.testId,
          testNumber: resultSet.testNumber,
        },
        resultSet.id,
        listed.classLevel,
        sheet.caption,
        columns,
        projected,
        sheet.fileName,
        sheet.published,
      );
      return true;
    });
    if (changed) touchedTests.add(resultSet.testNumber);
  }
  for (const testNumber of touchedTests) {
    await rebindOrphanScansForMarkedRolls({ schoolId, testNumber, classLevel: student.classLevel });
  }
}

type AssignableScan = {
  id: string;
  rollNo: string;
  studentName: string;
  testId: string;
  classLevel: number;
};

function scanBelongsToWalkIn(
  scan: { rollNo: string; studentName: string },
  sourceRoll: string,
  sourceName: string,
) {
  const scanRoll = foldRoll(scan.rollNo);
  if (sourceRoll) return scanRoll === sourceRoll;
  return !scanRoll && foldName(scan.studentName) === foldName(sourceName);
}

/** Prefer the OMR the results table showed; otherwise use the same roll/name match. */
async function resolveScanForWalkInAssign(filter: {
  schoolId: string;
  testNumber: number;
  classLevel: number;
  sourceRoll: string;
  sourceName: string;
  matchIndex: number;
  scanId?: string;
}): Promise<AssignableScan | undefined> {
  if (filter.scanId) {
    const scan = await scanRepository.findScanForAssign(filter.scanId);
    if (!scan || scan.schoolId !== filter.schoolId) {
      throw new AppError(404, "Saved OMR for this name-saved row was not found");
    }
    if (scan.classLevel !== filter.classLevel) {
      throw new AppError(400, "That OMR is not from this class");
    }
    if (scan.answerKey.testNumber !== filter.testNumber) {
      throw new AppError(400, "That OMR is not from this test");
    }
    if (!scanBelongsToWalkIn(scan, filter.sourceRoll, filter.sourceName)) {
      throw new AppError(400, "That OMR does not belong to this name-saved row");
    }
    return scan;
  }

  const matched = await findScanForWalkInAssign(filter);
  if (!matched) return undefined;
  const scan = await scanRepository.findScanForAssign(matched.id);
  return scan ?? undefined;
}

async function assertTargetRollHasNoOmr(scan: AssignableScan, targetRoll: string, schoolId: string) {
  if (foldRoll(scan.rollNo) === foldRoll(targetRoll)) return;
  const occupied = await scanRepository.findScanOnRoll({
    schoolId,
    rollNo: targetRoll,
    testId: scan.testId,
    classLevel: scan.classLevel,
  });
  if (occupied && occupied.id !== scan.id) {
    throw new AppError(
      409,
      `Registration ${targetRoll} already has a saved OMR for this test. Clear it first, or pick another registration.`,
    );
  }
}

/**
 * Move a name-saved / walk-in result onto a roster registration that has no marks yet.
 * Deletes the name-saved row and rebinds the saved OMR onto that registration.
 */
export async function assignWalkInResult(
  params: ResultSheetParams,
  input: AssignWalkInResultInput,
) {
  const resultSet = await resultRepository.findResultSet({ id: params.id });
  if (!resultSet) throw new AppError(404, "Result not found");

  const sheet = await resultRepository.findResultSheet({
    resultSetId: params.id,
    classLevel: params.classLevel,
  });
  if (!sheet) throw new AppError(404, "Class result not found");

  const columns = (sheet.columns as string[]) ?? [];
  const roles = columns.map(columnRole);
  const rollCol = roles.indexOf("roll");
  const nameCol = roles.indexOf("name");
  if (rollCol < 0) throw new AppError(400, "This sheet has no registration number column");

  const rows = sheet.rows.map(({ values }) => values as CellValue[]);
  const sourceRoll = foldRoll(input.sourceRoll);
  const sourceName = input.sourceName.trim().toLowerCase();
  const targetRoll = foldRoll(input.targetRoll);

  // Same registration as the row: nothing moves — just name a registration-only student.
  if (sourceRoll && sourceRoll === targetRoll) {
    const student = await studentRepository.findActiveStudentInSchool(resultSet.school.id, targetRoll);
    if (!student) {
      throw new AppError(404, `No active student with registration ${targetRoll} at this school`);
    }
    const typedName = titleCase(input.targetName ?? "").slice(0, 120);
    if (!isUnnamedStudent(student.name)) {
      throw new AppError(
        409,
        `${targetRoll} already has the name ${student.name}. Edit names on the Students page.`,
      );
    }
    if (typedName.length < 2) throw new AppError(422, "Enter the student name");
    await studentRepository.updateStudent(student.id, { name: typedName });
    await scanRepository.renameScansForRoll(resultSet.school.id, student.rollNo, typedName);
    await applyStudentNameToResults(resultSet.school.id, {
      rollNo: student.rollNo,
      name: typedName,
      classLevel: student.classLevel,
      programCode: student.program?.code ?? null,
    });
    notifyContentChanged({ kind: "students", schoolId: resultSet.school.id });
    notifyContentChanged({
      kind: KIND,
      schoolId: resultSet.school.id,
      adminOnly: !resultSet.published,
    });
    return { ok: true as const, targetRoll: student.rollNo, targetName: typedName };
  }

  const sourceMatches = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      const roll = foldRoll(row[rollCol]);
      const name = nameCol >= 0 ? String(row[nameCol] ?? "").trim().toLowerCase() : "";
      if (sourceRoll) return roll === sourceRoll;
      return !roll && name === sourceName;
    });
  if (sourceMatches.length === 0) {
    throw new AppError(404, "Name-saved result row not found");
  }
  const match = sourceMatches[input.sourceMatchIndex] ?? sourceMatches[0]!;
  if (!rowHasMarks(match.row, roles)) {
    throw new AppError(400, "That name-saved row has no marks to assign");
  }

  let found = await studentRepository.findActiveStudentInSchool(
    resultSet.school.id,
    targetRoll,
  );
  if (input.newStudent) {
    if (found) {
      throw new AppError(
        409,
        `Registration ${targetRoll} is already on the student list (${found.name}) — assign to it instead`,
      );
    }
    if (!resultSet.programCode) {
      throw new AppError(400, "This result has no learning program — add the student from Students");
    }
    // Rejects a reg already used at this school (inactive too) and full sections.
    await studentService.createWalkInFromOmr({
      schoolId: resultSet.school.id,
      name: titleCase(input.newStudent.name).slice(0, 120),
      rollNo: targetRoll,
      programCode: resultSet.programCode,
      classLevel: params.classLevel,
      sectionId: input.newStudent.sectionId ?? null,
    });
    found = await studentRepository.findActiveStudentInSchool(resultSet.school.id, targetRoll);
  }
  if (!found) {
    throw new AppError(404, `No active student with registration ${targetRoll} at this school`);
  }
  let target = found;
  if (target.classLevel !== params.classLevel) {
    throw new AppError(
      400,
      `Registration ${targetRoll} is in class ${target.classLevel}, not class ${params.classLevel}`,
    );
  }

  const targetAt = rows.findIndex((row) => foldRoll(row[rollCol]) === targetRoll);
  if (targetAt >= 0 && rowHasMarks(rows[targetAt]!, roles)) {
    throw new AppError(
      409,
      `Registration ${targetRoll} already has marks for this test. Clear them first, or pick an empty row.`,
    );
  }

  const scan = await resolveScanForWalkInAssign({
    schoolId: resultSet.school.id,
    testNumber: resultSet.testNumber,
    classLevel: params.classLevel,
    sourceRoll,
    sourceName: input.sourceName,
    matchIndex: input.sourceMatchIndex,
    scanId: input.scanId,
  });
  if (resultSet.programCode && target.program?.code && target.program.code !== resultSet.programCode) {
    throw new AppError(
      400,
      `Registration ${targetRoll} is in ${target.program.name}, not this result's program`,
    );
  }
  if (scan) {
    await assertTargetRollHasNoOmr(scan, target.rollNo, resultSet.school.id);
  }

  // Registration-only roster student: keep the name read off the OMR (never rename a named one).
  const typedName = titleCase(input.targetName ?? "").slice(0, 120);
  const renamed = typedName.length >= 2 && isUnnamedStudent(target.name);
  if (renamed) {
    target = await studentRepository.updateStudent(target.id, { name: typedName });
  }

  const assigned: CellValue[] = columns.map((_, index) => match.row[index] ?? null);
  roles.forEach((role, index) => {
    const value = identityCell(role, {
      rollNo: target.rollNo,
      name: target.name,
      classLevel: target.classLevel,
      sectionName: target.section?.name ?? null,
    });
    if (value !== undefined) assigned[index] = value;
  });

  const nextRows = rows.filter((_, index) => index !== match.index);
  if (targetAt >= 0) {
    const adjustedTarget = targetAt > match.index ? targetAt - 1 : targetAt;
    nextRows[adjustedTarget] = assigned;
  } else {
    nextRows.push(assigned);
  }

  const roster = (await studentRepository.listSchoolRoster(resultSet.school.id)).filter(
    (student) => !resultSet.programCode || student.program.code === resultSet.programCode,
  );
  const projected = projectSheetOntoRoster(
    columns,
    nextRows,
    roster.map((student) => ({
      rollNo: student.rollNo,
      name: student.name,
      classLevel: student.classLevel,
      sectionName: student.section?.name ?? null,
    })),
    params.classLevel,
  );

  const caption = sheet.caption.length
    ? sheet.caption
    : defaultCaption(params.classLevel, resultSet.testNumber, resultSet.testId);

  const programKey =
    resultSet.programCode ??
    `custom:${(resultSet.programName ?? "").toLowerCase().replace(/\s+/g, " ")}`;
  await writeClassSheet(
    {
      schoolId: resultSet.school.id,
      programCode: resultSet.programCode,
      programName: resultSet.programName,
      programKey,
      testId: resultSet.testId,
      testNumber: resultSet.testNumber,
    },
    resultSet.id,
    params.classLevel,
    caption,
    columns,
    projected,
    sheet.fileName,
  );

  // Results attach a registered student's OMR by roll only. Rebind the scan onto
  // the chosen registration, or View OMR and rank-card counts disappear.
  if (scan) {
    try {
      await scanRepository.rebindScanRoll(scan.id, {
        rollNo: target.rollNo,
        studentId: target.id,
        studentName: target.name,
        sectionName: target.section?.name ?? null,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new AppError(
          409,
          `Registration ${target.rollNo} already has a saved OMR for this test. Clear it first, or pick another registration.`,
        );
      }
      throw error;
    }
  }
  await rebindOrphanScansForMarkedRolls({
    schoolId: resultSet.school.id,
    testNumber: resultSet.testNumber,
    classLevel: params.classLevel,
  });

  if (renamed) {
    await scanRepository.renameScansForRoll(resultSet.school.id, target.rollNo, target.name);
    try {
      await applyStudentNameToResults(resultSet.school.id, {
        rollNo: target.rollNo,
        name: target.name,
        classLevel: target.classLevel,
        programCode: target.program?.code ?? null,
      });
    } catch (error) {
      logger.warn({ err: error, rollNo: target.rollNo }, "Could not refresh results with new student name");
    }
    notifyContentChanged({ kind: "students", schoolId: resultSet.school.id });
  }

  notifyContentChanged({
    kind: KIND,
    schoolId: resultSet.school.id,
    adminOnly: !resultSet.published,
  });

  return {
    ok: true as const,
    targetRoll: target.rollNo,
    targetName: target.name,
  };
}

/**
 * Delete one student's result for a class test: their marks leave the class sheet (ranks are
 * recalculated), and their saved OMR goes with it. Report cards are rendered from the sheet,
 * so they follow automatically. Registered students stay on the roster with a blank row;
 * walk-in rows disappear. A sheet left with no marks at all is removed.
 */
export async function deleteStudentResult(
  params: ResultSheetParams,
  input: DeleteStudentResultInput,
) {
  const resultSet = await resultRepository.findResultSet({ id: params.id });
  if (!resultSet) throw new AppError(404, "Result not found");
  const sheet = await resultRepository.findResultSheet({
    resultSetId: params.id,
    classLevel: params.classLevel,
  });
  if (!sheet) throw new AppError(404, "Class result not found");

  const columns = (sheet.columns as string[]) ?? [];
  const roles = columns.map(columnRole);
  const rollCol = roles.indexOf("roll");
  const nameCol = roles.indexOf("name");
  if (rollCol < 0) throw new AppError(400, "This sheet has no registration number column");

  const rows = sheet.rows.map(({ values }) => values as CellValue[]);
  const roll = foldRoll(input.roll);
  const name = input.name.trim().toLowerCase();
  if (!roll && !name) throw new AppError(400, "Pick a student to delete");

  const matches = rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      const rowRoll = foldRoll(row[rollCol]);
      if (roll) return rowRoll === roll;
      const rowName = nameCol >= 0 ? String(row[nameCol] ?? "").trim().toLowerCase() : "";
      return !rowRoll && rowName === name;
    });
  const match = matches[input.matchIndex] ?? matches[0];
  if (!match || !rowHasMarks(match.row, roles)) {
    throw new AppError(404, "No saved result for this student");
  }

  const schoolId = resultSet.school.id;
  await scanRepository.deleteClassScansForStudent(
    {
      schoolId,
      testNumber: resultSet.testNumber,
      classLevel: params.classLevel,
      program: resultSet.programCode || undefined,
    },
    { rollNo: roll, studentName: input.name, matchIndex: input.matchIndex },
  );

  const remaining = rows.filter((_, index) => index !== match.index);
  const published = sheet.published || resultSet.published;
  if (!remaining.some((row) => rowHasMarks(row, roles))) {
    const removed = await resultRepository.deleteClassSheetOrSet(params.id, params.classLevel);
    notifyContentChanged({
      kind: KIND,
      schoolId,
      adminOnly: !(published || removed.published),
    });
    return { ok: true as const, sheetRemoved: true as const };
  }

  const roster = (await studentRepository.listSchoolRoster(schoolId)).filter(
    (student) => !resultSet.programCode || student.program.code === resultSet.programCode,
  );
  const projected = projectSheetOntoRoster(
    columns,
    remaining,
    roster.map((student) => ({
      rollNo: student.rollNo,
      name: student.name,
      classLevel: student.classLevel,
      sectionName: student.section?.name ?? null,
    })),
    params.classLevel,
  );
  const caption = sheet.caption.length
    ? sheet.caption
    : defaultCaption(params.classLevel, resultSet.testNumber, resultSet.testId);
  await writeClassSheet(
    {
      schoolId,
      programCode: resultSet.programCode,
      programName: resultSet.programName,
      programKey:
        resultSet.programCode ??
        `custom:${(resultSet.programName ?? "").toLowerCase().replace(/\s+/g, " ")}`,
      testId: resultSet.testId,
      testNumber: resultSet.testNumber,
    },
    resultSet.id,
    params.classLevel,
    caption,
    columns,
    projected,
    sheet.fileName,
    sheet.published,
  );
  return { ok: true as const, sheetRemoved: false as const };
}

/**
 * Drop registration numbers from every result sheet at the school and recalculate ranks.
 * Empty class sheets (and empty result sets) are removed.
 */
export async function purgeRollsFromResults(schoolId: string, rollNos: string[]) {
  const folded = new Set(
    rollNos.map((roll) => foldRoll(roll)).filter((roll) => roll.length > 0),
  );
  if (folded.size === 0) return;

  const sheets = await resultRepository.listSchoolSheetsWithRows(schoolId);
  let touchedPublished = false;

  for (const sheet of sheets) {
    const columns = (sheet.columns as string[]) ?? [];
    const rollCol = columns.map(columnRole).indexOf("roll");
    if (rollCol < 0) continue;

    const rows = sheet.rows.map(({ values }) => values as CellValue[]);
    const kept = rows.filter((row) => !folded.has(foldRoll(row[rollCol])));
    if (kept.length === rows.length) continue;

    if (sheet.resultSet.published) touchedPublished = true;

    if (kept.length === 0) {
      const removed = await resultRepository.deleteClassSheetOrSet(
        sheet.resultSet.id,
        sheet.classLevel,
      );
      if (removed.published) touchedPublished = true;
      continue;
    }

    const meta: ResultSetMeta = {
      schoolId,
      programCode: sheet.resultSet.programCode,
      programName: sheet.resultSet.programName,
      programKey: sheet.resultSet.programKey,
      testId: sheet.resultSet.testId,
      testNumber: sheet.resultSet.testNumber,
    };
    await writeClassSheet(
      meta,
      sheet.resultSet.id,
      sheet.classLevel,
      sheet.caption,
      columns,
      recomputeSheet(columns, kept, sheet.classLevel),
      sheet.fileName,
    );
  }

  notifyContentChanged({ kind: KIND, schoolId, adminOnly: !touchedPublished });
}

/** Remove every class sheet for a school class (ranks/lists for that class go with it). */
export async function purgeClassFromResults(
  schoolId: string,
  classLevel: number,
  programKey?: string,
) {
  const { removedSheets, anyPublished } = await resultRepository.deleteClassSheetsForSchool(
    schoolId,
    classLevel,
    programKey,
  );
  if (removedSheets === 0) return;
  notifyContentChanged({ kind: KIND, schoolId, adminOnly: !anyPublished });
}

const sheetWhere = ({ id, classLevel }: ResultSheetParams, actor?: ContentActor) => ({
  classLevel,
  resultSet: { id, ...(actor && resultSetAccessFilter(actor)) },
});

function assertSheetClassAllowed(classLevel: number, actor?: ContentActor) {
  const allowed = actor ? resultSheetClassFilter(actor) : null;
  if (allowed && !allowed.includes(classLevel)) {
    throw new AppError(404, "Result not found");
  }
}

/** Highest total first; rows without a total keep their order at the end. */
function byRank(columns: string[], rows: CellValue[][]) {
  const totalCol = columns.map(columnRole).indexOf("total");
  if (totalCol < 0) return rows;
  return [...rows].sort(
    (a, b) => (numberCell(b[totalCol]) ?? -Infinity) - (numberCell(a[totalCol]) ?? -Infinity),
  );
}

/**
 * Results student list = school roster for this class, then walk-in / unregistered
 * OMR rows (not on the roster) appended at the end.
 */
/** CLASS cell is "10A" / "10" — require the class number, not a prefix (so 1 ≠ 10). */
function classCellMatches(text: string, classLevel: number) {
  const match = text.trim().match(/^(\d{1,2})/);
  return match ? Number(match[1]) === classLevel : false;
}

function rowHasMarkCells(row: CellValue[], roles: ReturnType<typeof columnRole>[]) {
  return roles.some(
    (role, index) =>
      (role === "subject" || role === "total") && numberCell(row[index]) != null,
  );
}

/** Copy subject/total marks onto a roster row that still has none (OMR name-match recovery). */
function absorbMarks(target: CellValue[], source: CellValue[], roles: ReturnType<typeof columnRole>[]) {
  if (!rowHasMarkCells(source, roles) || rowHasMarkCells(target, roles)) return;
  for (let index = 0; index < roles.length; index += 1) {
    if (roles[index] === "subject" || roles[index] === "total") {
      target[index] = source[index] ?? null;
    }
  }
}

function projectSheetOntoRoster(
  columns: string[],
  sheetRows: CellValue[][],
  roster: Array<{
    rollNo: string;
    name: string;
    classLevel: number;
    sectionName: string | null;
  }>,
  classLevel: number,
  peers?: RankPeerTotals,
): CellValue[][] {
  const roles = columns.map(columnRole);
  const rollCol = roles.indexOf("roll");
  const nameCol = roles.indexOf("name");
  const classCol = roles.indexOf("class");
  const byRoll = new Map<string, CellValue[]>();
  // One blank-roll row per name — repeated OMR saves of the same sheet must not stack.
  const blankByName = new Map<string, CellValue[]>();
  const blankUnnamed: CellValue[][] = [];
  for (const row of sheetRows) {
    const roll = rollCol >= 0 ? foldRoll(row[rollCol]) : "";
    if (!roll) {
      const name = nameCol >= 0 ? foldName(row[nameCol]) : "";
      if (!name) {
        blankUnnamed.push(row);
        continue;
      }
      const prior = blankByName.get(name);
      if (!prior || (rowHasMarkCells(row, roles) && !rowHasMarkCells(prior, roles))) {
        blankByName.set(name, row);
      }
      continue;
    }
    byRoll.set(roll, row);
  }

  // One roster seat per registration; blank-roll seats dedupe by name (imports allow shared "").
  const seenRosterRolls = new Set<string>();
  const seenBlankRosterNames = new Set<string>();
  const classRoster = roster.filter((student) => {
    if (student.classLevel !== classLevel) return false;
    const roll = foldRoll(student.rollNo);
    if (!roll) {
      const name = foldName(student.name);
      if (!name) return false;
      if (seenBlankRosterNames.has(name)) return false;
      seenBlankRosterNames.add(name);
      return true;
    }
    if (seenRosterRolls.has(roll)) return false;
    seenRosterRolls.add(roll);
    return true;
  });
  const rosterRolls = new Set(
    classRoster.map((student) => foldRoll(student.rollNo)).filter(Boolean),
  );
  const rosterNameIndexes = new Map<string, number[]>();
  classRoster.forEach((student, index) => {
    const name = foldName(student.name);
    if (!name) return;
    const list = rosterNameIndexes.get(name) ?? [];
    list.push(index);
    rosterNameIndexes.set(name, list);
  });

  const rosterRows = classRoster.map((student) => {
    const saved = byRoll.get(foldRoll(student.rollNo));
    const row = columns.map((_, index) => (saved ? (saved[index] ?? null) : null));
    roles.forEach((role, index) => {
      const value = identityCell(role, student);
      if (value !== undefined) row[index] = value;
    });
    return row;
  });

  const walkInRows: CellValue[][] = [];
  const walkInByName = new Map<string, CellValue[]>();
  const takeWalkInOrAbsorb = (saved: CellValue[]) => {
    if (classCol >= 0) {
      const text = String(saved[classCol] ?? "").trim();
      if (text && !classCellMatches(text, classLevel)) return;
    }
    const name = nameCol >= 0 ? foldName(saved[nameCol]) : "";
    const matches = name ? rosterNameIndexes.get(name) : undefined;
    // Unique roster name: put marks on that seat (this test only). Never keep a
    // second same-name walk-in beside a roster row that already has marks.
    if (matches?.length === 1) {
      const target = rosterRows[matches[0]!]!;
      if (rowHasMarkCells(saved, roles) && !rowHasMarkCells(target, roles)) {
        absorbMarks(target, saved, roles);
        return;
      }
      if (rowHasMarkCells(target, roles)) return;
      // Empty roster seat + markless ghost — drop.
      if (!rowHasMarkCells(saved, roles)) return;
    }
    const copy = columns.map((_, index) => saved[index] ?? null);
    // True walk-in (name not on roster, or ambiguous names) — this test’s sheet only.
    if (!name) {
      if (rowHasMarkCells(copy, roles)) walkInRows.push(copy);
      return;
    }
    // Several wrong regs / blank retries for the same printed name → keep one walk-in.
    const prior = walkInByName.get(name);
    if (!prior) {
      walkInByName.set(name, copy);
      return;
    }
    if (rowHasMarkCells(copy, roles) && !rowHasMarkCells(prior, roles)) {
      walkInByName.set(name, copy);
    }
  };

  for (const [roll, saved] of byRoll) {
    if (rosterRolls.has(roll)) continue;
    takeWalkInOrAbsorb(saved);
  }
  for (const saved of blankByName.values()) takeWalkInOrAbsorb(saved);
  for (const saved of blankUnnamed) takeWalkInOrAbsorb(saved);
  walkInRows.push(...walkInByName.values());
  // Drop markless ghosts (blank/wrong OMR leftovers) for every school — keep only scored walk-ins.
  const scoredWalkIns = walkInRows.filter((row) => rowHasMarkCells(row, roles));

  const rankedRoster = byRank(columns, recomputeSheet(columns, rosterRows, classLevel, peers));
  if (scoredWalkIns.length === 0) return rankedRoster;

  const rankedWalkIns = byRank(columns, recomputeSheet(columns, scoredWalkIns, classLevel, peers));
  const serialCol = roles.indexOf("serial");
  const combined = [...rankedRoster, ...rankedWalkIns];
  if (serialCol < 0) return combined;
  return combined.map((row, position) => {
    const next = [...row];
    next[serialCol] = position + 1;
    return next;
  });
}

async function paperRangesForTest(testId: string) {
  const key = await answerKeyRepository.findAnswerKeyByTestId(testId);
  return asSubjectRanges(key?.subjectRanges);
}

export async function getResultSheet(params: ResultSheetParams, actor?: ContentActor | SchoolAccountDto) {
  const contentActor = toContentActor(actor);
  assertSheetClassAllowed(params.classLevel, contentActor);
  const sheet = await resultRepository.findResultSheet(sheetWhere(params, contentActor));
  if (!sheet) throw new AppError(404, "Result not found");

  const resultSet = await resultRepository.findResultSet({
    id: params.id,
    ...(contentActor && resultSetAccessFilter(contentActor)),
  });
  const ranges = resultSet ? await paperRangesForTest(resultSet.testId) : [];

  const { rows, columns, updatedAt, caption, ...rest } = sheet;
  // Legacy "Overall Rank" → "Class Rank" before remap so marks/ranks keep their columns.
  let sheetColumns = normalizeRankHeaders(columns as string[]);
  let sheetRows = rows.map(({ values }) => values as CellValue[]);
  // Align published/school/teacher views with the evaluated OMR pattern (300 vs 400).
  if (resultSet) {
    const omrSubjects = await subjectsFromOmrScans(
      {
        schoolId: resultSet.school.id,
        programCode: resultSet.programCode,
        testNumber: resultSet.testNumber,
      },
      params.classLevel,
    );
    if (omrSubjects.length) {
      const next =
        columnsForExamSubjects(
          omrSubjects.map((row) => row.subject),
          { oldColumns: sheetColumns, rows: sheetRows },
        ) ?? null;
      if (next) {
        sheetRows = remapSheetToColumns(sheetColumns, next, sheetRows);
        sheetColumns = next;
      }
    }
  }
  const peers = resultSet
    ? await peerTotalsFor(
        resultSet.testNumber,
        params.classLevel,
        resultSet.school.id,
        resultSet.id,
      )
    : undefined;
  const ranked = withRankColumns(sheetColumns, sheetRows, params.classLevel, peers);
  let parsedColumns = ranked.columns;
  let parsedRows = ranked.rows;
  const parsedCaption = caption;

  const schoolId = resultSet?.school.id;
  if (schoolId) {
    const programCode = resultSet?.programCode;
    // One-shot heal: blank-roll walk-ins must not sit on the roster (every test).
    await retireBlankRollWalkIns(schoolId);
    // Class/program-scoped — full-school roster on every GET made large enter sheets lag.
    const roster = await studentRepository.listSchoolRoster(schoolId, {
      classLevel: params.classLevel,
      programCode,
    });
    parsedRows = projectSheetOntoRoster(
      parsedColumns,
      parsedRows,
      roster.map((student) => ({
        rollNo: student.rollNo,
        name: student.name,
        classLevel: student.classLevel,
        sectionName: student.section?.name ?? null,
      })),
      params.classLevel,
      peers,
    );
    // GET stays read-only — heal writes on every sheet open made data-entry lag.
    // Dedupe persists on OMR ingest / manual save instead.
  } else {
    parsedRows = byRank(parsedColumns, parsedRows);
  }

  const sectionTestIdsRaw =
    resultSet != null
      ? await answerKeyService
          .sectionTestIdsForClass(resultSet.school.id, resultSet.testNumber, params.classLevel)
          .catch(() => [])
      : [];
  // Keep header Test IDs aligned with this result set's program (multi-program classes).
  const sectionTestIds =
    resultSet?.programCode != null
      ? sectionTestIdsRaw.filter(
          (row) => !row.programCode || row.programCode === resultSet.programCode,
        )
      : sectionTestIdsRaw;

  if (contentActor?.kind === "teacher") {
    const roster = await studentRepository.listSchoolRoster(contentActor.teacher.schoolId);
    const scoped = projectSheetForTeacher(parsedColumns, parsedRows, contentActor.teacher, roster);
    parsedColumns = scoped.columns;
    parsedRows = scoped.rows;
    const paper = canonicalizePaperMaxes(parsedColumns, parsedRows, parsedCaption, ranges);
    return {
      ...rest,
      caption: paper.caption,
      columns: paper.columns,
      rows: paper.rows,
      rowCount: paper.rows.length,
      classLabel: scoped.classLabel,
      sectionTestIds,
      updatedAt: updatedAt.toISOString(),
    };
  }
  const paper = canonicalizePaperMaxes(parsedColumns, parsedRows, parsedCaption, ranges);
  return {
    ...rest,
    caption: paper.caption,
    columns: paper.columns,
    rows: paper.rows,
    rowCount: paper.rows.length,
    sectionTestIds,
    updatedAt: updatedAt.toISOString(),
  };
}

export async function getResultSheetFile(
  params: ResultSheetParams,
  actor?: ContentActor | SchoolAccountDto,
) {
  const contentActor = toContentActor(actor);
  assertSheetClassAllowed(params.classLevel, contentActor);
  const file = await resultRepository.findResultSheetFile(sheetWhere(params, contentActor));
  if (!file) throw new AppError(404, "Result not found");
  const data = await getObject(file.data);
  if (!data) throw new AppError(404, "Result file not found");
  const resultSet = await resultRepository.findResultSet({
    id: params.id,
    ...(contentActor && resultSetAccessFilter(contentActor)),
  });
  const fileName = resultSet
    ? resultSheetDownloadName(
        {
          schoolName: resultSet.school.name,
          programCode: resultSet.programCode,
          programName: resultSet.programName,
          testId: resultSet.testId,
          testNumber: resultSet.testNumber,
        },
        params.classLevel,
      )
    : file.fileName;
  return { fileName, data };
}

export async function listVisibleResultSets(actor: ContentActor) {
  const contentSlots = await resolveContentSlots(actor);
  const sets = await resultRepository.findResultSets(resultSetAccessFilter(actor));
  const visible = sets.filter((set) =>
    actor.kind === "school"
      ? resultSetVisibleToSchool(set, contentSlots, actor.school)
      : resultSetVisibleToTeacher(actor.teacher, set),
  );
  if (actor.kind !== "teacher") {
    const schoolId = actor.kind === "school" ? actor.school.id : null;
    const roster = schoolId ? await studentRepository.listSchoolRoster(schoolId) : [];
    return visible
      .map((set) => {
        const dto = withActorSheetFilter(toResultSetDto(set), actor, contentSlots);
        if (!schoolId) return dto;
        return {
          ...dto,
          classes: dto.classes.map((sheet) => ({
            ...sheet,
            rowCount: roster.filter(
              (student) =>
                student.classLevel === sheet.classLevel &&
                (!dto.program || student.program.code === dto.program),
            ).length,
          })),
        };
      })
      .filter((set) => set.classes.length > 0);
  }

  const roster = await studentRepository.listSchoolRoster(actor.teacher.schoolId);
  const dtos = [];
  for (const set of visible) {
    const dto = withActorSheetFilter(toResultSetDto(set), actor, contentSlots);
    const classes = [];
    for (const item of dto.classes) {
      const sheet = await resultRepository.findResultSheet({
        classLevel: item.classLevel,
        resultSet: { id: set.id },
      });
      if (!sheet) continue;
      const scoped = projectSheetForTeacher(
        sheet.columns as string[],
        sheet.rows.map(({ values }) => values as CellValue[]),
        actor.teacher,
        roster,
      );
      if (scoped.rows.length === 0) continue;
      classes.push({ ...item, rowCount: scoped.rows.length, label: scoped.classLabel });
    }
    if (classes.length === 0) continue;
    dtos.push({ ...dto, classes });
  }
  return dtos;
}

export async function countVisibleResultSets(actor: ContentActor) {
  if (actor.kind === "teacher") return (await listVisibleResultSets(actor)).length;
  return resultRepository.countResultSets(resultSetAccessFilter(actor));
}

export async function listSchoolResultSets(school: SchoolAccountDto) {
  return listVisibleResultSets({ kind: "school", school });
}

export async function setResultSetPublished(id: string, published: boolean) {
  const resultSet = await resultRepository.setResultSetPublished(id, published);
  if (!resultSet) throw new AppError(404, "Result not found");
  notifyContentChanged({ kind: KIND, schoolId: resultSet.school.id });
  return toResultSetDto(resultSet);
}

export async function setResultSheetPublished(id: string, classLevel: number, published: boolean) {
  const resultSet = await resultRepository.setResultSheetPublished(id, classLevel, published);
  if (!resultSet) throw new AppError(404, "Result not found");
  notifyContentChanged({ kind: KIND, schoolId: resultSet.school.id });
  return toResultSetDto(resultSet);
}

/** Public site: published results for one school (by School ID / code). */
export async function listPublicResultSets(schoolCode?: string) {
  await assertResultsPublic();
  const code = schoolCode?.trim();
  if (!code) {
    return { school: null, items: [] as ReturnType<typeof toResultSetDto>[] };
  }

  const school = await schoolRepository.findSchoolByCode(code);
  if (!school) {
    return { school: null, items: [] as ReturnType<typeof toResultSetDto>[] };
  }

  // Include unpublished sets/classes — public drive lists them as "Not Published" (not openable).
  const sets = await resultRepository.findResultSets({ schoolId: school.id });
  const items = sets.map((set) => toResultSetDto(set)).filter((set) => set.classes.length > 0);

  return {
    school: { id: school.id, name: school.name, code: school.code },
    items,
  };
}

export async function getPublicResultSet(id: string) {
  await assertResultsPublic();
  const resultSet = await resultRepository.findResultSet({ id });
  if (!resultSet) throw new AppError(404, "Result not found");
  const dto = toResultSetDto(resultSet);
  if (dto.classes.length === 0) throw new AppError(404, "Result not found");
  return dto;
}

export async function getPublicResultSheet(params: ResultSheetParams) {
  await assertResultsPublic();
  const sheet = await resultRepository.findResultSheet({
    classLevel: params.classLevel,
    resultSet: { id: params.id },
  });
  if (!sheet) throw new AppError(404, "Result not found");
  return getResultSheet(params);
}

export async function getPublicResultSheetFile(params: ResultSheetParams) {
  await assertResultsPublic();
  const sheet = await resultRepository.findResultSheet({
    classLevel: params.classLevel,
    published: true,
    resultSet: { id: params.id, published: true },
  });
  if (!sheet) throw new AppError(404, "Result not found");
  return getResultSheetFile(params);
}
