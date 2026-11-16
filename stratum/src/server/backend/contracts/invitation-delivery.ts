import { z } from "zod";
const id = z.string().uuid();
/** Private delivery states distinguish provider/destination-server evidence from recipient membership acceptance. */
export const invitationDeliveryState = z.enum([
  "unavailable",
  "queued",
  "attempted_unknown",
  "provider_accepted",
  "provider_delivered",
  "failed",
  "bounced",
  "complained",
]);
/** Server-to-server signed claim selects only a stored exact authorized version, never a caller recipient or token. */
export const invitationDeliveryCommand = z.strictObject({
  id,
  version: z.number().int().min(1).max(999_999_999_999_999),
  expiresAt: z.number().int().positive(),
});
/** Isolated committed claim, never browser-returned; envelope authentication must succeed before one provider request. */
export const invitationDeliveryClaim = z.strictObject({
  state: z.literal("claimed"),
  id,
  version: z.number().int().positive(),
  tokenVersion: z.number().int().positive(),
  attemptId: id,
  email: z.string().email().max(320),
  tokenDigest: z.string().regex(/^[a-f0-9]{64}$/),
  tokenEnvelope: z.string().regex(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{58}\.[A-Za-z0-9_-]{22}$/),
});
/** Minimal authenticated provider evidence; no email/body/subject payload is persisted. */
export const invitationDeliveryEvidence = z.strictObject({
  id,
  attemptId: id,
  providerId: id,
  eventId: z.string().regex(/^[A-Za-z0-9_/-]{1,200}$/),
  kind: z.enum(["provider_accepted", "provider_delivered", "failed", "bounced", "complained"]),
  occurredAt: z.string().datetime({ offset: true }),
});
/** Browser-safe delivery receipt; no token, envelope or identity projection. */
export const invitationDeliveryReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("evidence_recorded"),
    id,
    attemptId: id,
    delivery: invitationDeliveryState,
  }),
  z.strictObject({ state: z.literal("unknown") }),
  z.strictObject({ state: z.literal("denied") }),
]);
/** Exact immutable provider-event projection accepted by the restricted evidence function. */
export type InvitationDeliveryEvidence = z.infer<typeof invitationDeliveryEvidence>;
