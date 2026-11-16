import { z } from "zod";
const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const version = z.number().int().min(0).max(999_999_999_999_999);
const reference = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const instant = z
  .string()
  .max(64)
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
/** Exact identity-bound review or revocation; expiry/reference require real independent evidence, never a legal default. */
export const customerEligibilityCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("review"),
    id,
    version: version.max(999_999_999_999_998),
    policyVersion: z.string().min(1).max(80),
    reviewReference: reference,
    expiresAt: instant,
  }),
  z.strictObject({
    kind: z.literal("revoke"),
    id,
    version: version.min(1).max(999_999_999_999_998),
    reviewReference: reference,
  }),
]);
/** Strict own-command MFA binding contract; never customer onboarding, consent or membership authority. */
export type CustomerEligibilityCommand = z.infer<typeof customerEligibilityCommand>;
/** Minimal private exact-identity eligibility state; no account profile, legal body, raw review or other identity history. */
export const customerEligibilityRecord = z
  .strictObject({
    state: z.literal("eligibility"),
    id,
    email: z.string().min(3).max(320),
    version,
    currentPolicyVersion: z.string().min(1).max(80).nullable(),
    eligible: z.boolean(),
    record: z
      .strictObject({
        policyVersion: z.string().min(1).max(80),
        basis: z.literal("reviewed_adult_self"),
        reviewReference: reference,
        verifiedAt: instant,
        expiresAt: instant,
        revokedAt: instant.nullable(),
      })
      .nullable(),
  })
  .refine(
    (reply) =>
      (reply.version === 0) === (reply.record === null) &&
      (reply.record === null ||
        (Date.parse(reply.record.expiresAt) > Date.parse(reply.record.verifiedAt) &&
          (reply.record.revokedAt === null ||
            Date.parse(reply.record.revokedAt) >= Date.parse(reply.record.verifiedAt)))) &&
      (!reply.eligible ||
        (reply.record !== null &&
          reply.currentPolicyVersion === reply.record.policyVersion &&
          reply.record.revokedAt === null)),
  );
/** Exact read or acknowledged version/operation receipt; unknown is never permission to retry. */
export const customerEligibilityReply = z.discriminatedUnion("state", [
  customerEligibilityRecord,
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum(["review", "revoke"]),
    eligibility: customerEligibilityRecord,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
