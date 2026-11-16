import { z } from "zod";

const plain = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
/** Explicit operator-reviewed manual-payment policy, never supplied by a customer or inferred from a plan.
 * No default Till, timezone, period, refund or late-transfer rule is manufactured. The explicit calendar-month
 * rule constrains independently reviewed period instants; prose grants no confirmation, refund or renewal authority.
 * Receipt delivery selects only an account record or the fixed verified-recipient notice, not inbox delivery.
 * Optional lateTransferHandling applies only when explicitly retained in a new agreement. Absence grants no late activation.
 * Optional refundHandling permits only a separately reviewed full, unactivated manual refund; omission grants no authority.
 */
export const paymentPolicy = z.strictObject({
  version: plain(80),
  timezone: plain(80).refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }),
  dueMinutes: z.number().int().min(5).max(43200),
  tillNumber: z.string().regex(/^[0-9]{5,10}$/),
  instructions: plain(2000),
  periodPolicy: plain(2000),
  refundPolicy: plain(2000),
  lateTransferPolicy: plain(2000),
  noticePreferencePolicy: plain(1000),
  reviewReference: plain(200),
  periodRule: z.literal("reviewed_explicit_calendar_month"),
  receiptDelivery: z.enum(["account_only", "verified_email"]),
  refundHandling: z
    .strictObject({ rule: z.literal("reviewed_full_unactivated_manual") })
    .optional(),
  lateTransferHandling: z
    .strictObject({
      rule: z.literal("reviewed_calendar_month"),
      maximumMinutes: z.number().int().min(1).max(43200),
    })
    .optional(),
});
/** Validated private policy configuration; reviewReference must not enter an owned/public reply. */
export type PaymentPolicy = z.infer<typeof paymentPolicy>;
