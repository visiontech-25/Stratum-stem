import { z } from "zod";
/** Fixed reviewed marketing tags; requests can never select paths, URLs, tables or private/account caches. */
export const publicCacheTag = z.enum(["courses", "plans", "portfolio", "settings", "team", "faqs"]);
/** Narrow invalidation body; unique canonical ordered tags, one to six only. */
export const publicRevalidationCommand = z.strictObject({
  tags: z
    .array(publicCacheTag)
    .min(1)
    .max(6)
    .refine(
      (tags) => new Set(tags).size === tags.length && tags.join(",") === [...tags].sort().join(","),
    ),
});
/** Accepted framework invalidation calls, not proof of refreshed pages, withdrawal bounds or hosting success. */
export const publicRevalidationReceipt = z.strictObject({
  state: z.literal("invalidation_requested"),
  eventId: z.string().uuid(),
  attemptId: z.string().uuid(),
  tags: publicRevalidationCommand.shape.tags,
});
