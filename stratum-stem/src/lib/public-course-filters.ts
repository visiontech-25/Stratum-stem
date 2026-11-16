import { z } from "zod";

/** Bounded public catalogue filters; no identity, schedule, capacity or server-selected price. */
export const courseFilters = z.strictObject({
  skill: z.enum(["", "beginner", "intermediate", "advanced"]).optional(),
  mode: z.enum(["", "online", "in_person", "hybrid"]).optional(),
  age: z
    .union([
      z.literal(""),
      z
        .string()
        .regex(/^(0|[1-9][0-9]{0,2})$/)
        .refine((value) => Number(value) <= 120),
    ])
    .optional(),
});
/** Validated GET filter values; empty/omitted values mean no filtering, never eligibility. */
export type CourseFilters = z.infer<typeof courseFilters>;
