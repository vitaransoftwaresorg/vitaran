"use server";

import { revalidatePath } from "next/cache";
import { deleteDocument, publishDocument } from "@/features/documents/save";
import { ApiError } from "@/services/api-client";
import * as resultService from "@/services/results";
import { RESULTS_PATH, SCHOOL_RESULTS_PATH, TEACHER_RESULTS_PATH } from "./constants";

const NOUN = "result";

/** Admin + school/teacher portals must see replaces/publishes without a hard refresh. */
function revalidateResultViews() {
  revalidatePath(RESULTS_PATH);
  revalidatePath(SCHOOL_RESULTS_PATH);
  revalidatePath(TEACHER_RESULTS_PATH);
}

export async function saveManualResultAction(input: resultService.ManualResultSheetInput) {
  try {
    const resultSet = await resultService.saveManualResultSheet(input);
    revalidateResultViews();
    return { ok: true as const, resultSet };
  } catch (error) {
    const message =
      error instanceof ApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Couldn't save results";
    return { ok: false as const, message };
  }
}

export async function assignWalkInResultAction(
  resultSetId: string,
  classLevel: number,
  input: {
    sourceRoll: string;
    sourceName: string;
    sourceMatchIndex?: number;
    targetRoll: string;
    targetName?: string;
    newStudent?: { name: string; sectionId?: string };
    scanId?: string;
  },
) {
  try {
    const result = await resultService.assignWalkInResult(resultSetId, classLevel, input);
    revalidateResultViews();
    return result;
  } catch (error) {
    const message =
      error instanceof ApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Couldn't assign registration number";
    return { ok: false as const, message };
  }
}

/** Delete one student's result; their report card and OMR are removed with it. */
export async function deleteStudentResultAction(
  resultSetId: string,
  classLevel: number,
  input: { roll: string; name: string; matchIndex?: number },
) {
  try {
    const result = await resultService.deleteStudentResult(resultSetId, classLevel, input);
    revalidateResultViews();
    return { ok: true as const, sheetRemoved: result.sheetRemoved };
  } catch (error) {
    const message =
      error instanceof ApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Couldn't delete the result";
    return { ok: false as const, message };
  }
}

export async function setResultPublishedAction(id: string, published: boolean) {
  // No revalidatePath — refreshes the current page and blinks every publish switch.
  // Optimistic UI + SSE update portals / other tabs.
  return publishDocument(
    () => resultService.setResultSetPublished(id, published),
    RESULTS_PATH,
    NOUN,
    false,
  );
}

export async function setResultSheetPublishedAction(
  id: string,
  classLevel: number,
  published: boolean,
) {
  return publishDocument(
    () => resultService.setResultSheetPublished(id, classLevel, published),
    RESULTS_PATH,
    NOUN,
    false,
  );
}

export async function deleteResultAction(id: string) {
  const result = await deleteDocument(
    () => resultService.deleteResultSet(id),
    RESULTS_PATH,
    NOUN,
  );
  if (result.ok) revalidateResultViews();
  return result;
}

/** Delete one class sheet (and the parent set if it was the last class). */
export async function deleteResultSheetAction(id: string, classLevel: number) {
  const result = await deleteDocument(
    () => resultService.deleteResultSheet(id, classLevel),
    RESULTS_PATH,
    "class result",
  );
  if (result.ok) revalidateResultViews();
  return result;
}

/** Poll while OMR re-marks this result’s test ID after an answer-key change. */
export async function getResultRegradeStatusAction(
  id: string,
  portal: "admin" | "school" | "teacher" | "public",
) {
  try {
    const status =
      portal === "school"
        ? await resultService.getSchoolResultSetRegradeStatus(id)
        : portal === "teacher"
          ? await resultService.getTeacherResultSetRegradeStatus(id)
          : portal === "public"
            ? await resultService.getPublicResultSetRegradeStatus(id)
            : await resultService.getResultSetRegradeStatus(id);
    return { ok: true as const, ...status };
  } catch (error) {
    return {
      ok: false as const,
      regrading: false,
      testId: null as string | null,
      message: null as string | null,
      messageError: error instanceof Error ? error.message : "Could not check re-evaluation status.",
    };
  }
}
