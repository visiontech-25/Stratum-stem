import { z } from "zod";

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
export const credentialOperation = z.enum(["reauthenticate", "password", "recovery_password"]);
export const credentialEvidence = z.enum([
  "not_dispatched",
  "attempted_unknown",
  "provider_acknowledged",
]);
/** Secret-free fixed commands. Receipt permits are BFF-only capabilities, never browser state. */
export const credentialCommand = z.union([
  z.strictObject({ kind: credentialOperation, requestId: uuid }),
  z.strictObject({
    kind: z.literal("receipt"),
    requestId: uuid,
    claimId: uuid,
    operation: credentialOperation,
    evidence: credentialEvidence,
    receiptPermit: z.string().min(80).max(2048),
  }),
]);
export const credentialClaim = z.strictObject({
  state: z.literal("claimed"),
  operation: credentialOperation,
  requestId: uuid,
  claimId: uuid,
  dispatchBefore: z.number().int().safe().positive(),
  sessionDenial: z.enum(["committed", "not_required"]),
});
export const credentialRecorded = z.strictObject({
  state: z.literal("recorded"),
  operation: credentialOperation,
  requestId: uuid,
});
export type CredentialOperation = z.infer<typeof credentialOperation>;
export type CredentialEvidence = z.infer<typeof credentialEvidence>;
export type CredentialCommand = z.infer<typeof credentialCommand>;
export type CredentialClaim = z.infer<typeof credentialClaim>;
export type CredentialRecorded = z.infer<typeof credentialRecorded>;
