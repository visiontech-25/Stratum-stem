import "server-only";

import { z } from "zod";
import { accountCredentialKind } from "./account-credential-contract";

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
/** Server-to-server claims only. Never import this module from a client or publish its permit/IDs. */
export const accountCredentialClaim = z.strictObject({
  state: z.literal("claimed"),
  operation: accountCredentialKind,
  requestId: uuid,
  claimId: uuid,
  dispatchBefore: z.number().int().safe().positive(),
  sessionDenial: z.enum(["committed", "not_required"]),
  receiptPermit: z.string().min(80).max(2048),
});
const recorded = z.strictObject({
  state: z.literal("recorded"),
  operation: accountCredentialKind,
  requestId: uuid,
});
const denied = z.strictObject({
  state: z.literal("denied"),
  reason: z.enum(["session", "conflict", "budget", "validation", "unavailable"]),
});
const unknown = z.strictObject({
  state: z.literal("unknown"),
  operation: accountCredentialKind,
  phase: z.enum(["claim", "receipt"]),
});
export const accountCredentialBackendReply = z.union([
  accountCredentialClaim,
  recorded,
  denied,
  unknown,
]);
export type AccountCredentialClaim = z.infer<typeof accountCredentialClaim>;
