import { z } from "zod";

/** Independent server-owned copy of the six fixed public cache tags; no arbitrary path or content data. */
export const cacheTag = z.enum(["courses", "plans", "portfolio", "settings", "team", "faqs"]);
const tags = z
  .array(cacheTag)
  .min(1)
  .max(6)
  .refine(
    (values) =>
      new Set(values).size === values.length && values.join(",") === [...values].sort().join(","),
  );
/** One native oldest-due claim or expired-lease settlement, never an automatic queue drain. */
export const cacheClaimReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("idle") }),
  z.strictObject({
    state: z.literal("lease_unknown"),
    id: z.string().uuid(),
    attemptId: z.string().uuid(),
    exhausted: z.boolean(),
  }),
  z.strictObject({
    state: z.literal("claimed"),
    id: z.string().uuid(),
    attemptId: z.string().uuid(),
    tags,
    attempt: z.number().int().min(1).max(10),
  }),
]);
/** Exact same-event/attempt/tag evidence; unknown permits only a later bounded native safe-cache retry. */
export const cacheEvidenceCommand = z.strictObject({
  id: z.string().uuid(),
  attemptId: z.string().uuid(),
  outcome: z.enum(["unknown", "invalidation_requested"]),
  tags,
});
/** Native durable evidence receipt; invalidation_requested is not visitor-refresh proof. */
export const cacheEvidenceReply = z.strictObject({
  state: z.literal("evidence_recorded"),
  id: z.string().uuid(),
  attemptId: z.string().uuid(),
  outcome: z.enum(["unknown", "invalidation_requested"]),
  exhausted: z.boolean(),
  tags,
});
/** Fixed public endpoint acknowledgement validated before recording requested-invalidation evidence. */
export const cachePublicReceipt = z.strictObject({
  state: z.literal("invalidation_requested"),
  eventId: z.string().uuid(),
  attemptId: z.string().uuid(),
  tags,
});
/** Private header-HMAC invocation; caller supplies only a fresh attempt UUID and at most 60-second expiry. */
export const cacheInvocation = z.strictObject({
  attemptId: z.string().uuid(),
  expiresAt: z.number().int().positive(),
});
