import { z } from "zod";
import {
  accountCredentialReply,
  validateAccountCredentialReply,
} from "./account-credential-contract";

export const ACCOUNT_RECOVERY_MESSAGE =
  "If recovery can proceed, use the newest recovery email in this browser within ten minutes. Delivery is not confirmed. No password change or account access is confirmed.";
export const accountRecoveryPassword = z.strictObject({
  requestId: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  password: z.string().min(12).max(128),
});
export const accountRecoveryReply = z.union([
  accountCredentialReply,
  z.strictObject({
    state: z.literal("recovery_unknown"),
    exchange: z.literal("unknown"),
    password: z.literal("not_attempted"),
  }),
]);
export type AccountRecoveryReply = z.infer<typeof accountRecoveryReply>;

/** Checks only recovery-operation evidence; unknown exchange never means a changed password.
 * @returns A minimized reply; no recovered session, code, UUID or delivery address.
 * @throws Error on contradictory status/operation or malformed fields.
 */
export function validateAccountRecoveryReply(status: number, body: unknown): AccountRecoveryReply {
  const reply = accountRecoveryReply.parse(body);
  if (reply.state === "recovery_unknown") {
    if (status !== 503) throw new Error("Recovery response unavailable.");
    return reply;
  }
  return validateAccountCredentialReply(status, reply, "recovery_password");
}
