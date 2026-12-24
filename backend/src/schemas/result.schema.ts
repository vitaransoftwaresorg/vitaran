import { z } from "zod";
import { SchoolType } from "../generated/prisma/enums.js";

export const CLASS_LEVELS = Array.from({ length: 12 }, (_, index) => index + 1);

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

/**
 * Multipart text fields. Regular schools send `program` (catalog code), customized schools send `programName`;
 * the service checks which one applies to the chosen school.
 */
export const resultSetFieldsSchema = z.object({
  schoolId: z.uuid({ error: "Select a school" }),
  program: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(64).optional()),
  programName: z.preprocess(emptyToUndefined, z.string().trim().min(2).max(120).optional()),
  /** Freeform test ID — any non-empty string. */
  testId: z.string().trim().min(1, "Enter the test ID").max(64, "Keep the test ID under 64 characters"),
  /** Ordinal test number. */
  testNumber: z.coerce.number().int().min(1).max(18),
  /** Classes whose sheet should be deleted on update, e.g. "3,7". */
  removeClasses: z
    .preprocess(emptyToUndefined, z.string().optional())
    .transform((value) =>
      value
        ? [...new Set(value.split(",").map(Number))].filter((level) => CLASS_LEVELS.includes(level))
        : [],
    ),
});

export const listResultSetsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  testNumber: z.coerce.number().int().min(1).max(18).optional(),
  type: z.enum(SchoolType).optional(),
  schoolId: z.uuid().optional(),
});

/** Public results: guests enter the school's ID (code), e.g. 1018. */
export const listPublicResultSetsQuerySchema = z.object({
  school: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1, "Enter the school ID").max(64).optional(),
  ),
});

export const resultSetIdParamsSchema = z.object({
  id: z.uuid(),
});

export const resultSheetParamsSchema = z.object({
  id: z.uuid(),
  classLevel: z.coerce.number().int().min(1).max(12),
});

const resultCellSchema = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);

/** Admin class table: the sheet's columns and one row of cells per student. */
export const manualResultSheetSchema = resultSetFieldsSchema.omit({ removeClasses: true }).extend({
  classLevel: z.coerce.number().int().min(1).max(12),
  columns: z.array(z.string().trim().min(1).max(120)).min(1).max(60),
  rows: z.array(z.array(resultCellSchema).max(60)).min(1, "Add at least one student").max(2000),
  resultSetId: z.uuid().optional(),
});

export const classResultTemplateQuerySchema = resultSetFieldsSchema
  .pick({ schoolId: true, program: true, programName: true, testNumber: true })
  .extend({ classLevel: z.coerce.number().int().min(1).max(12) });

/** Assign a name-saved / walk-in result row onto an empty registration number. */
export const assignWalkInResultSchema = z.object({
  /** Current roll on the name-saved row (empty string for blank / name-only). */
  sourceRoll: z.string().trim().max(32).default(""),
  /** Name on the row — disambiguates blank rolls; empty for a registration-only student. */
  sourceName: z.string().trim().max(200).default(""),
  /** 0-based index among matching name-saved rows when several share the same name. */
  sourceMatchIndex: z.coerce.number().int().min(0).max(200).default(0),
  /** Roster registration number that currently has no marks for this test. */
  targetRoll: z
    .string()
    .trim()
    .regex(/^\d{7}$/, "Enter a 7-digit registration number"),
  /** Read off the OMR — saved only when the target registration has no name yet. */
  targetName: z.string().trim().max(120).optional(),
  /** Admin: the registration is not on the roster — enroll this new student, then assign. */
  newStudent: z
    .object({
      name: z.string().trim().min(2, "Enter the student name").max(120),
      sectionId: z.preprocess(emptyToUndefined, z.uuid().optional()),
    })
    .optional(),
  /** Saved OMR shown on that name-saved row — rebound onto the target registration. */
  scanId: z.preprocess(emptyToUndefined, z.uuid().optional()),
});

/** Delete one student's result (marks, report card and saved OMR) from a class sheet. */
export const deleteStudentResultSchema = z.object({
  /** Registration number on the row (empty string for blank / name-only walk-ins). */
  roll: z.string().trim().max(32).default(""),
  /** Name on the row — used to disambiguate blank rolls. */
  name: z.string().trim().max(200).default(""),
  /** 0-based index among matching name-saved rows when several share the same name. */
  matchIndex: z.coerce.number().int().min(0).max(200).default(0),
});

export type DeleteStudentResultInput = z.infer<typeof deleteStudentResultSchema>;
export type ResultSetFields = z.infer<typeof resultSetFieldsSchema>;
export type ListResultSetsQuery = z.infer<typeof listResultSetsQuerySchema>;
export type ResultSheetParams = z.infer<typeof resultSheetParamsSchema>;
export type ManualResultSheetInput = z.infer<typeof manualResultSheetSchema>;
export type ClassResultTemplateQuery = z.infer<typeof classResultTemplateQuerySchema>;
export type AssignWalkInResultInput = z.infer<typeof assignWalkInResultSchema>;
