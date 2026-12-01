import { z } from "zod";

export const loginDiagnoseAccountTypeSchema = z.enum([
  "school",
  "teacher",
  "head_office",
  "admin_employee",
]);

export const loginDiagnoseQuerySchema = z.object({
  type: loginDiagnoseAccountTypeSchema,
  /** Email, school/HO code, or phone. */
  query: z.string().trim().min(1, "Enter an email, code, or phone").max(120),
});

export const loginDiagnoseResetSchema = z.object({
  type: loginDiagnoseAccountTypeSchema,
  id: z.uuid(),
});

export type LoginDiagnoseQueryInput = z.infer<typeof loginDiagnoseQuerySchema>;
export type LoginDiagnoseResetInput = z.infer<typeof loginDiagnoseResetSchema>;
