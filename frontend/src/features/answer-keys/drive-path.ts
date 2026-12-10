import { ANSWER_KEYS_PATH, SCHOOL_KEYS_PATH } from "./constants";
import type { SchoolType } from "@/types/school";

export type DrivePath = {
  /** Regular catalog program folder. */
  program?: string;
  /** Customized school folder. */
  schoolId?: string;
  testNumber?: number;
  /** Class row within a test (upload target). */
  classLevel?: number;
};

export type DriveSchool = {
  id: string;
  name: string;
  code: string;
  type: SchoolType;
  programs?: string[];
  offerings?: Array<{ code: string; name: string; classLevels: number[] }>;
};

export const DRIVE_TESTS = Array.from({ length: 18 }, (_, index) => index + 1);

export const ANSWER_KEYS_FOLDER_STORAGE = "vitaran:answer-keys-folder";
export const ANSWER_KEYS_FOLDER_CRUMBS = "vitaran:answer-keys-folder-crumbs";
export const SCHOOL_KEYS_FOLDER_STORAGE = "vitaran:school-keys-folder";
export const SCHOOL_KEYS_FOLDER_CRUMBS = "vitaran:school-keys-folder-crumbs";

export type AnswerKeysFolderCrumb = { label: string; href: string };

export function answerKeysFolderHref(
  path: DrivePath,
  programs: Array<{ code: string; type?: string }> = [],
) {
  const params = new URLSearchParams();
  const programType = programs.find((program) => program.code === path.program)?.type;
  // School folders are always customized — never inherit REGULAR from an enrolled catalog code.
  const type = path.schoolId
    ? "CUSTOMIZED"
    : programType ?? (path.program ? "REGULAR" : undefined);
  if (type) params.set("type", type);
  if (path.program) params.set("program", path.program);
  if (path.schoolId) params.set("school", path.schoolId);
  if (path.testNumber) params.set("test", String(path.testNumber));
  const query = params.toString();
  return query ? `${ANSWER_KEYS_PATH}?${query}` : ANSWER_KEYS_PATH;
}

function pathOnlyOf(href: string) {
  return href.split("?")[0] ?? href;
}

export function isAnswerKeysFolderHref(href: string) {
  const pathOnly = pathOnlyOf(href);
  return (
    !href.includes("://") &&
    (pathOnly === ANSWER_KEYS_PATH ||
      pathOnly === "/school/answer-keys" ||
      pathOnly === "/teacher/answer-keys")
  );
}

export function isSchoolKeysFolderHref(href: string) {
  const pathOnly = pathOnlyOf(href);
  return !href.includes("://") && pathOnly === SCHOOL_KEYS_PATH;
}

function readFolderCrumbs(storageKey: string): AnswerKeysFolderCrumb[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const { label, href } = row as Record<string, unknown>;
      if (typeof label !== "string" || typeof href !== "string" || !label.trim() || !href.trim()) {
        return [];
      }
      return [{ label, href }];
    });
  } catch {
    return [];
  }
}

/** Persist Answer Keys folder trail only — never writes School Keys storage. */
export function writeAnswerKeysFolderTrail(href: string, crumbs: AnswerKeysFolderCrumb[]) {
  if (typeof window === "undefined") return;
  if (!isAnswerKeysFolderHref(href)) return;
  try {
    window.sessionStorage.setItem(ANSWER_KEYS_FOLDER_STORAGE, href);
    window.sessionStorage.setItem(
      ANSWER_KEYS_FOLDER_CRUMBS,
      JSON.stringify(crumbs.filter((crumb) => isAnswerKeysFolderHref(crumb.href))),
    );
  } catch {
    // ignore
  }
}

/** Persist School Keys folder trail only — never writes Answer Keys storage. */
export function writeSchoolKeysFolderTrail(href: string, crumbs: AnswerKeysFolderCrumb[]) {
  if (typeof window === "undefined") return;
  if (!isSchoolKeysFolderHref(href)) return;
  try {
    window.sessionStorage.setItem(SCHOOL_KEYS_FOLDER_STORAGE, href);
    window.sessionStorage.setItem(
      SCHOOL_KEYS_FOLDER_CRUMBS,
      JSON.stringify(crumbs.filter((crumb) => isSchoolKeysFolderHref(crumb.href))),
    );
  } catch {
    // ignore
  }
}

export function readAnswerKeysFolderCrumbs(): AnswerKeysFolderCrumb[] {
  return readFolderCrumbs(ANSWER_KEYS_FOLDER_CRUMBS);
}

export function readSchoolKeysFolderCrumbs(): AnswerKeysFolderCrumb[] {
  return readFolderCrumbs(SCHOOL_KEYS_FOLDER_CRUMBS);
}

/** Last Answer Keys drive folder — never a School Keys URL. */
export function readAnswerKeysReturnHref() {
  if (typeof window === "undefined") return null;
  const from = new URLSearchParams(window.location.search).get("from");
  if (from && isAnswerKeysFolderHref(from)) return from;
  try {
    const stored = window.sessionStorage.getItem(ANSWER_KEYS_FOLDER_STORAGE);
    if (stored && isAnswerKeysFolderHref(stored)) return stored;
  } catch {
    // ignore
  }
  return null;
}

/** Last School Keys drive folder — never an Answer Keys URL. */
export function readSchoolKeysReturnHref() {
  if (typeof window === "undefined") return null;
  const from = new URLSearchParams(window.location.search).get("from");
  if (from && isSchoolKeysFolderHref(from)) return from;
  try {
    const stored = window.sessionStorage.getItem(SCHOOL_KEYS_FOLDER_STORAGE);
    if (stored && isSchoolKeysFolderHref(stored)) return stored;
  } catch {
    // ignore
  }
  return null;
}

export function isAnswerKeysEditorPath(pathname: string) {
  return /\/answer-keys\/[^/]+\/(answers|edit)$/.test(pathname);
}

export function isSchoolKeysEditorPath(pathname: string) {
  return /\/school-keys\/[^/]+\/answers$/.test(pathname);
}

/** Either answer-key or school-key editor (answers / edit). */
export function isAnswerKeyEditorPath(pathname: string) {
  return isAnswerKeysEditorPath(pathname) || isSchoolKeysEditorPath(pathname);
}
