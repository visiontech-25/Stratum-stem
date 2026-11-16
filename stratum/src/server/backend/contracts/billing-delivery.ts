import { z } from "zod";
import { paymentReference } from "./payment";

const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
/** Retained billing-mail outcome only; none of these states authorizes another send or financial change.
 * Accepted is provider processing, delivered is reported destination-server delivery, never inbox placement or reading.
 */
export const billingMailEvidenceState = z.enum([
  "provider_accepted",
  "provider_delivered",
  "failed",
  "bounced",
  "complained",
]);
/** Minimal authenticated callback contract, without recipient, body, raw provider ID or payment authority. */
export const billingDeliveryEvidence = z.strictObject({
  reference: paymentReference,
  attemptId: id,
  providerId: id,
  eventId: z.string().regex(/^brevo\/[a-f0-9]{64}$/),
  kind: billingMailEvidenceState,
  occurredAt: z.string().datetime({ offset: true }).max(64),
});
/** Acknowledged native evidence receipt; the delivery state may already contain a stronger out-of-order outcome. */
export const billingDeliveryReceipt = z.strictObject({
  state: z.literal("evidence_recorded"),
  reference: paymentReference,
  attemptId: id,
  delivery: billingMailEvidenceState,
});
/** Exact billing callback evidence accepted only by the separately restricted native evidence operation. */
export type BillingDeliveryEvidence = z.infer<typeof billingDeliveryEvidence>;
