import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  invitationDeliveryEvidence,
  type InvitationDeliveryEvidence,
} from "../contracts/invitation-delivery";
import { brevoWebhookEvent } from "./brevo-evidence";
const id = z.string().uuid();

/** MAC binds one retained invitation/committed attempt without granting access or choosing a recipient.
 * @param invitationId Native invitation UUID.
 * @param attemptId Native one-shot attempt UUID.
 * @param key Dedicated bounded invitation correlation key.
 * @returns Brevo-domain-separated lowercase SHA-256 MAC. Malformed inputs throw.
 */
export function invitationAttemptBinding(
  invitationId: string,
  attemptId: string,
  key: string,
): string {
  return createHmac(
    "sha256",
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(key),
  )
    .update(`staff-invitation-brevo-v1:${id.parse(invitationId)}:${id.parse(attemptId)}`)
    .digest("hex");
}

/** Projects authenticated Brevo callbacks to minimal invitation/attempt evidence, never contacts or bearer tokens.
 * @param payload Bounded parsed payload after dedicated webhook-header authentication.
 * @param key Dedicated invitation correlation key matching the original send.
 * @returns Exact native evidence with provider-ID binding and deterministic replay key.
 * @throws {Error} On malformed events, missing custom header or failed MAC. Delivery is not inbox or acceptance.
 */
export function invitationWebhookEvidence(
  payload: unknown,
  key: string,
): InvitationDeliveryEvidence {
  const event = brevoWebhookEvent(payload);
  const correlation = /^invitation:([a-f0-9-]{36}):([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(
    event.correlation,
  );
  if (!correlation) throw new Error("Invitation evidence unavailable.");
  const invitationId = id.parse(correlation[1]),
    attemptId = id.parse(correlation[2]);
  const expected = invitationAttemptBinding(invitationId, attemptId, key);
  if (!timingSafeEqual(Buffer.from(correlation[3]), Buffer.from(expected)))
    throw new Error("Invitation evidence unavailable.");
  return invitationDeliveryEvidence.parse({
    id: invitationId,
    attemptId,
    providerId: event.providerId,
    eventId: event.eventId,
    kind: event.kind,
    occurredAt: event.occurredAt,
  });
}
