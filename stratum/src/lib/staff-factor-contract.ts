import { z } from "zod";
import { UUID } from "./staff-identifiers";

/** Minimal own-factor projection: no names, secrets, challenges or identity fields. */
export const staffFactorProjection = z
  .object({
    factors: z
      .array(z.object({ id: z.string().regex(UUID) }).strict())
      .max(10)
      .refine((factors) => new Set(factors.map((factor) => factor.id)).size === factors.length),
  })
  .strict();
export type StaffFactorProjection = z.infer<typeof staffFactorProjection>;
