import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { inquiryDeliveryEvidence, type InquiryDeliveryEvidence } from "../contracts/inquiry";
import { brevoWebhookEvent } from "./brevo-evidence";

const secret = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);
const id = z.string().uuid();

/** MAC binds one stored inquiry message/committed attempt; tags never choose recipients or authorize a send.
 * @param messageId Native message UUID.
 * @param attemptId Native one-shot attempt UUID committed before provider work.
 * @param key Dedicated bounded inquiry correlation key, not the Brevo or Supabase credential.
 * @returns Lowercase SHA-256 MAC, with Brevo-specific domain separation.
 * @throws {Error} For malformed identifiers or missing key.
 */
export function inquiryAttemptBinding(messageId: string, attemptId: string, key: string): string {
  return createHmac("sha256", secret.parse(key))
    .update(`inquiry-brevo-v1:${id.parse(messageId)}:${id.parse(attemptId)}`)
    .digest("hex");
}

/** Projects authenticated Brevo callbacks to exact native inquiry evidence, discarding recipient/subject/body.
 * @param payload Bounded parsed payload after dedicated custom-header authentication.
 * @param correlationKey Dedicated inquiry correlation key matching the original committed send.
 * @returns Minimal evidence using a domain-separated provider-ID binding and deterministic replay key.
 * @throws {Error} On missing/incorrect X-Mailin-custom correlation or unsupported/malformed callback.
 * @remarks Destination-server delivery is not inbox placement or reading. No SDK, second provider or resend.
 */
export function inquiryWebhookEvidence(
  payload: unknown,
  correlationKey: string,
): InquiryDeliveryEvidence {
  const event = brevoWebhookEvent(payload);
  const correlation = /^inquiry:([a-f0-9-]{36}):([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(
    event.correlation,
  );
  if (!correlation) throw new Error("Inquiry evidence unavailable.");
  const messageId = id.parse(correlation[1]),
    attemptId = id.parse(correlation[2]);
  const expected = inquiryAttemptBinding(messageId, attemptId, correlationKey);
  if (!timingSafeEqual(Buffer.from(correlation[3]), Buffer.from(expected)))
    throw new Error("Inquiry evidence unavailable.");
  return inquiryDeliveryEvidence.parse({
    messageId,
    attemptId,
    providerId: event.providerId,
    eventId: event.eventId,
    kind: event.kind,
    occurredAt: event.occurredAt,
  });
}
