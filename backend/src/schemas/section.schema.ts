import { z } from "zod";
import { examPatternsForClassLevel } from "../scan/exam-pattern.js";

/** Trim, drop leading hyphens (people type "-MAHI" after Class-Sec), uppercase. */
function normalizeSectionName(value: string) {
  return value
    .trim()
    .replace(/^-+/, "")
    .trim()
    .toUpperCase();
}

const optionalSectionName = z
  .string()
  .trim()
  .max(32)
  .transform((value) => {
    const next = normalizeSectionName(value);
    return next.length === 0 ? null : next;
  })
  .nullable()
  .optional();

const requiredSectionName = z
  .string()
  .trim()
  .max(32)
  .transform(normalizeSectionName)
  .pipe(z.string().min(1, "Section name is required"));

/** Legacy DB column — not enforced; school seat limit is the only cap. */
const optionalSeatCount = z.number().int().min(1).max(5000).optional().default(5000);

/** OMR subject pattern for the class/section — scored at scan time from this value. */
export const examPatternSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.enum(["MPCB", "PCB", "MPC", "MATH", "PHY", "CHEM", "BIO", "SCI", "MS"]));

/** Subject access for one section — independent of sibling sections. */
const sectionSubjectsSchema = z
  .array(z.string().trim().min(1).max(64).transform((value) => value.toUpperCase()))
  .max(20)
  .transform((values) => [...new Set(values)]);

export const createSectionSchema = z
  .object({
    classLevel: z.number().int().min(1).max(12),
    /** Omit / blank = Section A (default when the class has no other sections). */
    name: optionalSectionName,
    programId: z.uuid(),
    studentCount: optionalSeatCount,
    examPattern: examPatternSchema,
    subjects: sectionSubjectsSchema.optional(),
    classTeacherId: z.uuid().nullable().optional(),
    applyTeacherToClass: z.boolean().optional().default(false),
  })
  .superRefine((data, ctx) => {
    const allowed = examPatternsForClassLevel(data.classLevel);
    if (!(allowed as readonly string[]).includes(data.examPattern)) {
      ctx.addIssue({
        code: "custom",
        path: ["examPattern"],
        message:
          data.classLevel <= 5
            ? "Classes 1–5 use Maths, Sciences, or Maths Sciences"
            : "Classes 6–12 use MPCB, PCB, MPC, Maths, Physics, Chemistry, or Biology",
      });
    }
  });

export const updateSectionSchema = z
  .object({
    name: requiredSectionName,
    programId: z.uuid(),
    studentCount: z.number().int().min(1).max(5000).optional(),
    examPattern: examPatternSchema,
    subjects: sectionSubjectsSchema,
    classTeacherId: z.uuid().nullable(),
    applyTeacherToClass: z.boolean().optional().default(false),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export const updateSchoolClassSchema = z
  .object({
    programId: z.uuid(),
    studentCount: z.number().int().min(1).max(5000).optional(),
    examPattern: examPatternSchema,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field is required",
  });

export const sectionIdParamsSchema = z.object({
  id: z.uuid(),
});

export type CreateSectionInput = z.infer<typeof createSectionSchema>;
export type UpdateSectionInput = z.infer<typeof updateSectionSchema>;
export type UpdateSchoolClassInput = z.infer<typeof updateSchoolClassSchema>;
