export const ANSWER_KEY_NOUN = "answer key";

export const ANSWER_KEYS_PATH = "/admin/answer-keys";

/**
 * Per-school override keys (OMR can score with these instead of the base key).
 * Regular schools override the platform key. Customized schools override their customized key.
 */
export const SCHOOL_KEYS_PATH = "/admin/school-keys";

/** Photo attached to an objection, streamed through the portal's own session. */
export const objectionImageHref = (portal: "admin" | "school" | "teacher", objectionId: string) =>
  `/${portal}/answer-keys/objections/${encodeURIComponent(objectionId)}/image`;
export const ANSWER_KEY_UPLOAD_PATH = `${ANSWER_KEYS_PATH}/upload`;

/** Where a signed-in school views its answer keys (school portal). */
export const SCHOOL_ANSWER_KEYS_PATH = "/school/answer-keys";

/** Where a signed-in teacher views their answer keys (teacher portal). */
export const TEACHER_ANSWER_KEYS_PATH = "/teacher/answer-keys";
