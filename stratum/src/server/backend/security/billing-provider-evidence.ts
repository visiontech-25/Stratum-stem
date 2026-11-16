import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  billingDeliveryEvidence,
  type BillingDeliveryEvidence,
} from "../contracts/billing-delivery";
import { paymentReference } from "../contracts/payment";
import { brevoWebhookEvent } from "./brevo-evidence";

const secret = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);
const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
/** Binds one receipt to its committed Brevo attempt; never selects a recipient or permits sending.
 * @param reference Canonical nonauthorizing payment selector.
 * @param attemptId Native one-shot attempt UUID committed before network work.
 * @param key Dedicated billing correlation key, separate from API, callback and dispatch keys.
 * @returns Domain-separated lowercase SHA-256 MAC; historical receipt bindings remain unchanged.
 * @throws {Error} For malformed identifiers or missing correlation key.
 */
export function billingAttemptBinding(reference: string, attemptId: string, key: string): string {
  return createHmac("sha256", secret.parse(key))
    .update(`billing-brevo-v1:${paymentReference.parse(reference)}:${id.parse(attemptId)}`)
    .digest("hex");
}
/** Binds a separate period-ended reminder to its native one-shot dispatch release, never receipt consent.
 * @param reference Canonical nonauthorizing owned-payment selector.
 * @param attemptId Exact reminder attempt UUID whose reservation and release were acknowledged before sending.
 * @param key Existing dedicated billing correlation key; no new provider credential.
 * @returns Reminder-domain-separated lowercase SHA-256 MAC; it cannot substitute for a receipt MAC.
 * @throws {Error} For malformed identifiers or correlation key.
 * @remarks This authenticates original-send correlation only, not arbitrary provider fields, recipient authority or a resend.
 */
export function billingReminderBinding(reference: string, attemptId: string, key: string): string {
  return createHmac("sha256", secret.parse(key))
    .update(`billing-reminder-brevo-v1:${paymentReference.parse(reference)}:${id.parse(attemptId)}`)
    .digest("hex");
}
/** Projects an authenticated Brevo callback to minimal billing evidence for its original receipt or reminder attempt.
 * @param payload Bounded parsed provider payload after dedicated custom-header authentication.
 * @param key Existing billing correlation key matching the original send.
 * @param remindersReviewed Separate reminder SQL/correlation availability, default false; never sending authority.
 * @returns Exact reference/attempt/provider binding, semantic replay ID, kind and occurrence instant.
 * @throws {Error} For unsupported events, unreviewed reminder correlation or a missing/mismatched original-send MAC.
 * @remarks Native globally unique attempts select separate histories. No purpose, contact/body/provider raw ID is retained.
 * Delivery is destination-server evidence, not inbox placement; callbacks cannot claim, charge, renew or resend.
 */
export function billingWebhookEvidence(
  payload: unknown,
  key: string,
  remindersReviewed = false,
): BillingDeliveryEvidence {
  const event = brevoWebhookEvent(payload);
  const correlation =
    /^(billing|billing-reminder):(pay_[a-f0-9]{48}):([a-f0-9-]{36}):([a-f0-9]{64})$/.exec(
      event.correlation,
    );
  if (!correlation || (correlation[1] === "billing-reminder" && !remindersReviewed))
    throw new Error("Billing evidence unavailable.");
  const reference = paymentReference.parse(correlation[2]),
    attemptId = id.parse(correlation[3]);
  const expected =
    correlation[1] === "billing"
      ? billingAttemptBinding(reference, attemptId, key)
      : billingReminderBinding(reference, attemptId, key);
  if (!timingSafeEqual(Buffer.from(correlation[4]), Buffer.from(expected)))
    throw new Error("Billing evidence unavailable.");
  return billingDeliveryEvidence.parse({
    reference,
    attemptId,
    providerId: event.providerId,
    eventId: event.eventId,
    kind: event.kind,
    occurredAt: event.occurredAt,
  });
}
