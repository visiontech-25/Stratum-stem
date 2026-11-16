import { z } from "zod";

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
export const accountCredentialKind = z.enum(["reauthenticate", "password", "recovery_password"]);
export const accountCredentialInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("reauthenticate"), requestId: uuid }),
  z.strictObject({
    kind: z.literal("password"),
    requestId: uuid,
    password: z.string().min(12).max(128),
    nonce: z.string().regex(/^[A-Za-z0-9]{6,128}$/),
    continuation: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    currentPassword: z.string().min(1).max(128).optional(),
  }),
  z.strictObject({
    kind: z.literal("recovery_password"),
    requestId: uuid,
    password: z.string().min(12).max(128),
  }),
]);
const denied = z.strictObject({
  state: z.literal("denied"),
  reason: z.enum(["session", "conflict", "budget", "validation", "unavailable"]),
});
/** Browser evidence is deliberately weaker than a password/session settlement claim. */
export const accountCredentialReply = z.union([
  denied,
  z.strictObject({
    state: z.literal("unknown"),
    operation: accountCredentialKind,
    phase: z.literal("claim"),
    provider: z.literal("not_attempted"),
  }),
  z.strictObject({
    state: z.literal("credential"),
    operation: accountCredentialKind,
    sql: z.literal("committed"),
    sessionDenial: z.enum(["committed", "not_required"]),
    dispatch: z.enum(["not_dispatched", "attempted_unknown", "provider_acknowledged"]),
    receipt: z.enum(["recorded", "unknown", "not_attempted"]),
    sharedFence: z.enum(["acknowledged", "unknown", "not_required"]),
    cleanup: z.enum(["acknowledged", "unknown", "not_attempted"]),
    cookies: z.literal("publication_suppressed"),
    continuation: z
      .strictObject({
        nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
        expiresAt: z.number().int().safe().positive(),
      })
      .nullable(),
  }),
]);
export type AccountCredentialKind = z.infer<typeof accountCredentialKind>;
export type AccountCredentialInput = z.infer<typeof accountCredentialInput>;
export type AccountCredentialReply = z.infer<typeof accountCredentialReply>;

/** Validates response status and operation-specific evidence without upgrading acknowledgment to settlement.
 * @throws Error for malformed, contradictory, cross-operation or unexpected-status replies.
 */
export function validateAccountCredentialReply(
  status: number,
  value: unknown,
  kind: AccountCredentialKind,
): AccountCredentialReply {
  const reply = accountCredentialReply.parse(value);
  if (reply.state === "denied") {
    const expected = {
      session: 401,
      conflict: 409,
      budget: 429,
      validation: 400,
      unavailable: 503,
    };
    if (status !== expected[reply.reason] && !(reply.reason === "validation" && status === 413))
      throw new Error("Credential reply unavailable.");
    return reply;
  }
  if (reply.operation !== kind || status !== (reply.state === "unknown" ? 503 : 200))
    throw new Error("Credential reply unavailable.");
  if (reply.state === "credential") {
    if (
      reply.sessionDenial !== (kind === "reauthenticate" ? "not_required" : "committed") ||
      (kind === "reauthenticate" &&
        (reply.sharedFence !== "not_required" || reply.cleanup !== "not_attempted")) ||
      (kind !== "reauthenticate" &&
        (reply.sharedFence === "not_required" ||
          (reply.dispatch !== "not_dispatched" && reply.sharedFence !== "acknowledged"))) ||
      (reply.continuation !== null &&
        (kind !== "reauthenticate" ||
          reply.dispatch !== "provider_acknowledged" ||
          reply.receipt !== "recorded" ||
          reply.continuation.expiresAt > Date.now() + 600000)) ||
      (reply.cleanup !== "not_attempted" &&
        (kind === "reauthenticate" ||
          reply.sharedFence !== "acknowledged" ||
          reply.dispatch !== "provider_acknowledged"))
    )
      throw new Error("Credential reply unavailable.");
  }
  return reply;
}
