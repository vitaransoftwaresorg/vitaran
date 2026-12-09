import { z } from "zod";
import { titleText } from "../utils/title-case.js";
import { StudentStatus } from "../generated/prisma/enums.js";

const email = z.email().trim().toLowerCase().max(254);

const parentPhone = z
  .union([z.string(), z.null()])
  .transform((value) => (value == null ? "" : value.replace(/[\s-]/g, "")))
  .pipe(
    z.union([
      z.literal(""),
      z.string().regex(/^\+?\d{10,14}$/, "Invalid mobile number"),
    ]),
  )
  .transform((value) => (value === "" ? null : value));

/** Empty → null; otherwise title-cased name (min 2 chars). */
const optionalParentName = z
  .union([z.string(), z.null()])
  .transform((value) => (value == null ? "" : value.trim()))
  .pipe(z.union([z.literal(""), titleText(2, 120)]))
  .transform((value) => (value === "" ? null : value));

/** Empty string allowed; otherwise title-cased (min 2 chars). */
const optionalStudentName = z
  .union([z.string(), z.null()])
  .transform((value) => (value == null ? "" : value.trim()))
  .pipe(z.union([z.literal(""), titleText(2, 120)]));

/** 7 digits, or blank / all zeros → shared empty string (many students may share it). */
const rollNoField = z.preprocess((value) => {
  const digits = String(value ?? "").replace(/\D/g, "").slice(0, 7);
  if (!digits || /^0+$/.test(digits)) return "";
  return digits;
}, z.union([z.literal(""), z.string().regex(/^\d{7}$/, "Registration number must be 7 digits")]));

const studentRowSchema = z.object({
  name: optionalStudentName,
  rollNo: rollNoField,
  email: email.optional().nullable(),
  parentName: optionalParentName,
  parentPhone: parentPhone.optional(),
  /** Per-row section; falls back to the bulk `sectionId` when omitted. */
  sectionId: z.uuid().optional().nullable(),
});

export const createStudentSchema = studentRowSchema.extend({
  programId: z.uuid(),
  classLevel: z.number().int().min(1).max(12),
  sectionId: z.uuid().optional().nullable(),
  status: z.enum(StudentStatus).default(StudentStatus.ACTIVE),
});

export const createStudentsBulkSchema = z.object({
  programId: z.uuid(),
  classLevel: z.number().int().min(1).max(12),
  /** Default section when a row does not set its own `sectionId`. */
  sectionId: z.uuid().optional().nullable(),
  students: z.array(studentRowSchema).min(1).max(300),
});

export const updateStudentSchema = z
  .object({
    name: optionalStudentName,
    rollNo: rollNoField,
    email: email.nullable(),
    parentName: optionalParentName,
    parentPhone,
    programId: z.uuid(),
    classLevel: z.number().int().min(1).max(12),
    sectionId: z.uuid().nullable(),
    status: z.enum(StudentStatus),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export const listStudentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
  schoolId: z.uuid().optional(),
  programId: z.uuid().optional(),
  classLevel: z.coerce.number().int().min(1).max(12).optional(),
  sectionId: z.uuid().optional(),
  /** When true, only students with no section (whole class). */
  wholeClass: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  status: z.enum(StudentStatus).optional(),
  q: z.string().trim().max(120).optional(),
});

export const studentIdParamsSchema = z.object({
  id: z.uuid(),
});

/** `ids` is a comma-separated list, in print order. */
/** Optional class filter for school / class roster PDF. */
export const rosterPdfQuerySchema = z.object({
  classLevel: z.coerce.number().int().min(1).max(12).optional(),
});

export const studentProfilesPdfQuerySchema = z.object({
  ids: z
    .string()
    .transform((value) => value.split(",").map((id) => id.trim()).filter(Boolean))
    .pipe(z.array(z.uuid()).min(1).max(300)),
});

/** year = all tests; tests = per-test rank cards; subjects = one subject or all subjects across tests. */
export const reportCardKindSchema = z.enum(["year", "tests", "subjects"]).default("tests");

const reportSubjectSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() && value.trim().toLowerCase() !== "all" ? value.trim() : undefined),
  z.string().trim().min(1).max(64).optional(),
);

/** When kind=tests: omit/all = every test; else one test number (1–18). */
const reportTestSchema = z.preprocess((value) => {
  if (value == null || value === "") return undefined;
  if (typeof value === "string" && value.trim().toLowerCase() === "all") return undefined;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isInteger(n) ? n : value;
}, z.number().int().min(1).max(18).optional());

export const studentReportCardsQuerySchema = z.object({
  kind: reportCardKindSchema,
  /** When kind=subjects: omit/all = every subject; else one subject label (e.g. MATHEMATICS). */
  subject: reportSubjectSchema,
  /** When kind=tests: omit/all = every test; else one test number. */
  test: reportTestSchema,
});

export const classReportCardsQuerySchema = studentProfilesPdfQuerySchema.extend({
  kind: reportCardKindSchema,
  subject: reportSubjectSchema,
  test: reportTestSchema,
});

export type ReportCardKind = z.infer<typeof reportCardKindSchema>;

export const setStudentStatusSchema = z.object({
  status: z.enum(StudentStatus),
});

export type CreateStudentInput = z.infer<typeof createStudentSchema>;
export type CreateStudentsBulkInput = z.infer<typeof createStudentsBulkSchema>;
export type UpdateStudentInput = z.infer<typeof updateStudentSchema>;
export type ListStudentsQuery = z.infer<typeof listStudentsQuerySchema>;

/** Class subject-report matrix (students × tests). */
export const subjectReportQuerySchema = z.object({
  schoolId: z.uuid().optional(),
  classLevel: z.coerce.number().int().min(1).max(12),
  sectionId: z.uuid().optional(),
  /** ALL | MATHEMATICS | PHYSICS | CHEMISTRY | BIOLOGY */
  subject: z.string().trim().min(1).max(32).optional(),
});

export type SubjectReportQueryInput = z.infer<typeof subjectReportQuerySchema>;
