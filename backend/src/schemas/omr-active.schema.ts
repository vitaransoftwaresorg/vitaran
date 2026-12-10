import { z } from "zod";

export const omrActiveResetSchema = z.object({
  ownerKey: z.string().trim().min(1).max(120),
  testId: z.string().trim().min(1).max(64),
  classLevel: z.coerce.number().int().min(1).max(12).nullable().optional(),
});

export type OmrActiveResetInput = z.infer<typeof omrActiveResetSchema>;
