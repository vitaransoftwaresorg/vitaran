import { z } from "zod";
import { SchoolType } from "../generated/prisma/enums.js";
import { subjectCodeSchema } from "../utils/subject.js";
import { TEST_ID_MESSAGE, TEST_ID_PATTERN } from "../utils/test-id.js";

const programCode = z.string().trim().min(1).max(64);

const testIdField = z.string().trim().regex(TEST_ID_PATTERN, TEST_ID_MESSAGE);

export const uploadAnswerKeyQuerySchema = z.object({
  program: programCode,
  type: z.enum(SchoolType),
  schoolId: z.uuid().optional(),
  testId: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined))
    .refine((value) => value === undefined || TEST_ID_PATTERN.test(value), TEST_ID_MESSAGE),
  testNumber: z.coerce.number().int().min(1).max(18),
  classLevel: z.coerce.number().int().min(1).max(12),
});

export const updateAnswerKeyQuerySchema = uploadAnswerKeyQuerySchema;

export const listAnswerKeysQuerySchema = z.object({
  /** Omit to load every matching key (admin drive / dashboard alignment). */
  limit: z.coerce.number().int().min(1).max(5000).optional(),
  testNumber: z.coerce.number().int().min(1).max(18).optional(),
  program: programCode.optional(),
  type: z.enum(SchoolType).optional(),
  schoolId: z.uuid().optional(),
});

export const schoolTestsQuerySchema = z.object({
  schoolId: z.uuid(),
});

export const schoolSectionKeysQuerySchema = z
  .object({
    schoolId: z.uuid(),
    sectionId: z.uuid().optional(),
    classLevel: z.coerce.number().int().min(1).max(12).optional(),
    programCode: z.string().trim().min(1).max(64).optional(),
  })
  .refine((value) => Boolean(value.sectionId || (value.classLevel && value.programCode)), {
    message: "Select a program and class",
  });

export const schoolKeyCountsQuerySchema = z.object({
  schoolId: z.uuid().optional(),
});

export const ensureSchoolSectionKeySchema = z.object({
  platformKeyId: z.uuid(),
  schoolId: z.uuid(),
  sectionId: z.uuid().optional().nullable(),
  programCode: z.string().trim().min(1).max(64).optional(),
});

/** Create a school key with no platform/customized key to copy from yet. */
export const createSchoolSectionKeySchema = z.object({
  schoolId: z.uuid(),
  sectionId: z.uuid().optional().nullable(),
  programCode,
  classLevel: z.coerce.number().int().min(1).max(12),
  testNumber: z.coerce.number().int().min(1).max(18),
});

export const answerKeyIdParamsSchema = z.object({
  id: z.uuid(),
});

const questionKey = z.string().regex(/^\d+$/);
const keyAnswer = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.string().regex(/^(ADD|[A-D](\/[A-D])*)$/, "Use A–D, two options like B/C, or ADD"));

export const saveAnswerKeyAnswersSchema = z.object({
  answers: z.record(questionKey, keyAnswer),
  explanations: z.record(questionKey, z.string().max(4000)).default({}),
  printedAnswers: z.record(questionKey, keyAnswer).optional(),
  subjectRanges: z
    .array(
      z.object({
        subject: subjectCodeSchema,
        from: z.number().int().min(1).max(200),
        to: z.number().int().min(1).max(200),
        maxMarks: z.number().int().min(0).max(1000),
      }),
    )
    .default([]),
  /** Question ranges with a key type. Omitted questions stay normal. */
  keyTypeRanges: z
    .array(
      z
        .object({
          from: z.number().int().min(1).max(200),
          to: z.number().int().min(1).max(200),
          type: z.enum(["normal", "mcq"]),
          correctMarks: z.coerce.number().int().min(0).max(100),
          wrongMarks: z.coerce.number().int().min(0).max(100),
        })
        .refine((row) => row.to >= row.from, {
          message: "To must be greater than or equal to From",
          path: ["to"],
        }),
    )
    .default([]),
  testId: testIdField.optional(),
  correctMarks: z.coerce.number().int().min(0).max(100).default(4),
  wrongMarks: z.coerce.number().int().min(0).max(100).default(0),
});

export const setAnswerKeyTestIdSchema = z.object({
  testId: testIdField,
});

export const checkTestIdQuerySchema = z.object({
  testId: testIdField,
  /** The key being edited, so its own ID does not count as taken. */
  exceptId: z.uuid().optional(),
});

export type UploadAnswerKeyQuery = z.infer<typeof uploadAnswerKeyQuerySchema>;
export type UpdateAnswerKeyQuery = z.infer<typeof updateAnswerKeyQuerySchema>;
export type SchoolSectionKeysQuery = z.infer<typeof schoolSectionKeysQuerySchema>;
export type SchoolKeyCountsQuery = z.infer<typeof schoolKeyCountsQuerySchema>;
export type EnsureSchoolSectionKeyInput = z.infer<typeof ensureSchoolSectionKeySchema>;
export type CreateSchoolSectionKeyInput = z.infer<typeof createSchoolSectionKeySchema>;
export type ListAnswerKeysQuery = z.infer<typeof listAnswerKeysQuerySchema>;
export type SchoolTestsQuery = z.infer<typeof schoolTestsQuerySchema>;
export type SaveAnswerKeyAnswersInput = z.infer<typeof saveAnswerKeyAnswersSchema>;
export type SetAnswerKeyTestIdInput = z.infer<typeof setAnswerKeyTestIdSchema>;
export type CheckTestIdQuery = z.infer<typeof checkTestIdQuerySchema>;
