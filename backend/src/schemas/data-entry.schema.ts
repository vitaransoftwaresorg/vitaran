import { z } from "zod";

const dayKey = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "Invalid date");

/** Optional inclusive date range (IST days). */
export const dataEntryProgressQuerySchema = z
  .object({
    from: dayKey.optional(),
    to: dayKey.optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to, {
    message: "From date must be on or before the To date",
    path: ["to"],
  });

export type DataEntryProgressQueryInput = z.infer<typeof dataEntryProgressQuerySchema>;

export const dataEntryPendingPdfQuerySchema = z.object({
  kind: z.enum(["students", "results"]),
});

export type DataEntryPendingPdfQueryInput = z.infer<typeof dataEntryPendingPdfQuerySchema>;
