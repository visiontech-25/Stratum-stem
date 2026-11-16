import { z } from "zod";

const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
/** Unpredictable selector only; native customer identity always supplies ownership. */
export const paymentReference = z.string().regex(/^pay_[a-f0-9]{48}$/);
const version = z.number().int().min(1).max(2147483645);
const instant = z.string().datetime({ offset: true });
const text = (maximum: number) => z.string().min(1).max(maximum);
/** Per-agreement receipt choice, independent of the immutable original policy; version0 is that policy's choice. */
export const receiptPreference = z.strictObject({
  version: z.number().int().min(0).max(100),
  delivery: z.enum(["account_only", "verified_email"]),
});
/** Separate period-ended email choice. Missing evidence and terminal version100 are account-only;
 * the final version is reserved for withdrawal, so the bounded history cannot trap an email opt-in.
 */
export const reminderPreference = z
  .strictObject({
    version: z.number().int().min(0).max(100),
    delivery: z.enum(["account_only", "verified_email"]),
  })
  .refine((value) => ![0, 100].includes(value.version) || value.delivery === "account_only");
/** Current owned reminder-only snapshot, never a refreshed payment or rights-page record.
 * The sending window ends exactly seven UTC days after the immutable reviewed period ends.
 * Attempt evidence has no recipient/provider identifier; acceptance is not inbox delivery or resend permission.
 */
export const paymentReminder = z
  .strictObject({
    reference: paymentReference,
    preference: reminderPreference,
    periodStartsAt: instant,
    periodEndsAt: instant,
    expiresAt: instant,
    timezone: text(80),
    emailChoiceAvailable: z.boolean(),
    attempt: z
      .strictObject({
        state: z.enum([
          "attempted_unknown",
          "provider_accepted",
          "provider_delivered",
          "failed",
          "bounced",
          "complained",
        ]),
        attemptedAt: instant,
      })
      .nullable(),
  })
  .refine(
    (value) =>
      Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt) &&
      Date.parse(value.expiresAt) === Date.parse(value.periodEndsAt) + 604800000 &&
      (!value.attempt || !value.emailChoiceAvailable),
  );
/** Exact customer-only obligations, untouched closure, renewal and separately owned notice choices.
 * Reminder reads do not widen retained agreement/rights snapshots; reminder opt-in cannot charge or renew.
 * Code submission records evidence on a still-open manual agreement, including after due; no verification,
 * replacement terms, late-activation permission, refund, amount, recipient or recurring authority.
 */
export const paymentCommand = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("payment_read"),
      reference: paymentReference.nullable(),
      after: paymentReference.nullable(),
    })
    .refine((value) => !value.reference || !value.after),
  z.strictObject({
    kind: z.literal("payment_create"),
    requestId: id,
    planId: id,
    planVersion: version,
    policyVersion: text(80),
  }),
  z.strictObject({
    kind: z.literal("payment_submit"),
    requestId: id,
    reference: paymentReference,
    version: z.literal(1),
    code: z.string().regex(/^[A-Z0-9]{10}$/),
  }),
  z.strictObject({
    kind: z.literal("payment_cancel"),
    requestId: id,
    reference: paymentReference,
    version: z.literal(1),
  }),
  z.strictObject({
    kind: z.literal("payment_expire"),
    requestId: id,
    reference: paymentReference,
    version: z.literal(1),
  }),
  z.strictObject({
    kind: z.literal("payment_receipt_preference"),
    requestId: id,
    reference: paymentReference,
    version: z.number().int().min(0).max(99),
    delivery: receiptPreference.shape.delivery,
  }),
  z.strictObject({ kind: z.literal("payment_reminder_read"), reference: paymentReference }),
  z
    .strictObject({
      kind: z.literal("payment_reminder_preference"),
      requestId: id,
      reference: paymentReference,
      version: z.number().int().min(0).max(99),
      delivery: receiptPreference.shape.delivery,
    })
    .refine((value) => value.version !== 99 || value.delivery === "account_only"),
  z.strictObject({
    kind: z.literal("payment_renew"),
    requestId: id,
    reference: paymentReference,
    version: z.literal(3),
    planId: id,
    planVersion: version,
    policyVersion: text(80),
  }),
]);
/** Minimal retained manual resolution; original agreement status/period remain unchanged. No private codes or reviewers. */
export const paymentResolution = z
  .strictObject({
    version: z.number().int().min(1).max(3),
    state: z.enum(["transfer_reviewed", "refund_authorized", "refund_recorded"]),
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    paidAt: instant,
    refundedAt: instant.nullable(),
  })
  .refine(
    (value) =>
      value.version ===
        ({ transfer_reviewed: 1, refund_authorized: 2, refund_recorded: 3 } as const)[
          value.state
        ] &&
      (value.state === "refund_recorded") === (value.refundedAt !== null) &&
      (!value.refundedAt || Date.parse(value.refundedAt) >= Date.parse(value.paidAt)),
  );
/** Customer-safe completed full refund. Amount is integer KES minor units; timestamps are actual return and recording instants.
 * Private outgoing transaction and review references are excluded. Approval alone never creates this receipt.
 */
export const paymentCompletedRefund = z
  .strictObject({
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    refundedAt: instant,
    recordedAt: instant,
  })
  .refine((value) => Date.parse(value.recordedAt) >= Date.parse(value.refundedAt));
/** Owned immutable agreement projection with a separate completed-refund receipt; contains no code, provider ID, staff identity or private review reference. */
export const ownedPayment = z
  .strictObject({
    reference: paymentReference,
    version,
    status: z.enum(["pending", "submitted", "confirmed", "rejected", "cancelled", "expired"]),
    method: z.enum(["mpesa_till", "paystack"]),
    providerState: z.enum(["attempted_unknown", "checkout_ready", "verified_transfer"]).nullable(),
    allowedMethods: z.strictObject({ manual: z.boolean(), paystack: z.boolean() }),
    purpose: z.literal("subscription"),
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    planId: id,
    planVersion: version,
    planName: text(120),
    termsVersion: text(80),
    termsSummary: text(2000),
    policyVersion: text(80),
    timezone: text(80),
    tillNumber: z.string().regex(/^[0-9]{5,10}$/),
    instructions: text(2000),
    periodPolicy: text(2000),
    refundPolicy: text(2000),
    lateTransferPolicy: text(2000),
    noticePreferencePolicy: text(1000),
    receiptDelivery: z.enum(["account_only", "verified_email"]),
    receiptPreference,
    createdAt: instant,
    dueAt: instant,
    resolution: paymentResolution.nullable(),
    completedRefund: paymentCompletedRefund.nullable().default(null),
    subscription: z
      .strictObject({ startsAt: instant, endsAt: instant })
      .refine((value) => Date.parse(value.endsAt) > Date.parse(value.startsAt))
      .nullable(),
  })
  .refine(
    (value) =>
      (value.receiptPreference.version !== 0 ||
        value.receiptPreference.delivery === value.receiptDelivery) &&
      (value.receiptPreference.delivery !== "verified_email" ||
        value.receiptDelivery === "verified_email") &&
      Date.parse(value.dueAt) > Date.parse(value.createdAt) &&
      (!value.completedRefund ||
        (value.completedRefund.amountMinor === value.amountMinor &&
          Date.parse(value.completedRefund.refundedAt) >= Date.parse(value.createdAt))) &&
      value.version === (value.status === "pending" ? 1 : value.status === "submitted" ? 2 : 3) &&
      (!value.resolution ||
        (value.method === "mpesa_till" &&
          ["submitted", "rejected", "cancelled", "expired"].includes(value.status) &&
          value.subscription === null)) &&
      (value.status === "confirmed") === (value.subscription !== null) &&
      (value.method === "paystack") === (value.providerState !== null) &&
      (value.method !== "paystack" ||
        value.status === "pending" ||
        (value.status === "confirmed" && value.providerState === "verified_transfer")),
  );
/** Current published availability only; absence/withdrawal never blocks retained owned reads. */
const paymentAvailability = {
  policyVersion: text(80).nullable(),
  agreementEnabled: z.boolean(),
  renewalEnabled: z.boolean(),
  methods: z.strictObject({ manual: z.boolean(), paystack: z.boolean() }),
};
/** Bounded owned read/commit evidence. Current availability cannot rewrite an agreement's allowedMethods. */
export const paymentReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("payments"),
    records: z.array(ownedPayment).max(30),
    next: paymentReference.nullable(),
    ...paymentAvailability,
  }),
  z.strictObject({
    state: z.literal("payment"),
    record: ownedPayment.nullable(),
    ...paymentAvailability,
  }),
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum([
      "payment_create",
      "payment_submit",
      "payment_cancel",
      "payment_expire",
      "payment_renew",
    ]),
    requestId: id,
    record: ownedPayment,
  }),
  z.strictObject({
    state: z.literal("receipt_preference"),
    operation: z.literal("payment_receipt_preference"),
    requestId: id,
    reference: paymentReference,
    preference: receiptPreference,
  }),
  z.strictObject({ state: z.literal("reminder"), record: paymentReminder }),
  z.strictObject({
    state: z.literal("reminder_preference"),
    operation: z.literal("payment_reminder_preference"),
    requestId: id,
    reference: paymentReference,
    preference: reminderPreference,
  }),
  z.strictObject({
    state: z.literal("denied"),
    reason: z.enum(["session", "conflict", "budget", "validation", "unavailable"]),
  }),
  z.strictObject({
    state: z.literal("unknown"),
    operation: z.enum([
      "payment_create",
      "payment_submit",
      "payment_cancel",
      "payment_expire",
      "payment_renew",
      "payment_receipt_preference",
      "payment_reminder_preference",
    ]),
  }),
]);
/** Exact customer payment command; fixed server routes never accept arbitrary operation names. */
export type PaymentCommand = z.infer<typeof paymentCommand>;
/** Customer-safe native payment evidence, excluding browser presentation expiry. */
export type PaymentReply = z.infer<typeof paymentReply>;
/** Validates receipt purpose, request binding and exact selectors before acknowledged COMMIT/presentation.
 * @throws Error on wrong status/purpose/reference/version or an impossible continuation.
 */
export function validatePaymentReply(
  status: number,
  candidate: unknown,
  command: PaymentCommand,
): PaymentReply {
  const reply = paymentReply.parse(candidate);
  if (reply.state === "denied") {
    const expected = {
      session: 401,
      conflict: 409,
      budget: 429,
      validation: 400,
      unavailable: 503,
    };
    if (
      status !== expected[reply.reason] &&
      !(reply.reason === "validation" && [403, 413, 415].includes(status))
    )
      throw new Error("Invalid denial.");
  } else if (reply.state === "unknown") {
    if (
      status !== 503 ||
      command.kind === "payment_read" ||
      command.kind === "payment_reminder_read" ||
      reply.operation !== command.kind
    )
      throw new Error("Invalid uncertainty.");
  } else {
    if (status !== 200) throw new Error("Invalid receipt.");
    if (command.kind === "payment_read") {
      if (
        (reply.state !== "payment" && reply.state !== "payments") ||
        reply.agreementEnabled !==
          (reply.policyVersion !== null && (reply.methods.manual || reply.methods.paystack)) ||
        (reply.policyVersion === null && (reply.methods.manual || reply.methods.paystack)) ||
        (reply.renewalEnabled && !reply.agreementEnabled)
      )
        throw new Error("Invalid current availability.");
      if (
        command.reference
          ? reply.state !== "payment" ||
            (reply.record !== null && reply.record.reference !== command.reference)
          : reply.state !== "payments" ||
            new Set(reply.records.map((row) => row.reference)).size !== reply.records.length ||
            (reply.next !== null &&
              (reply.records.length !== 30 ||
                reply.next === command.after ||
                reply.next !== reply.records.at(-1)?.reference))
      )
        throw new Error("Wrong read.");
    } else if (command.kind === "payment_reminder_read") {
      if (reply.state !== "reminder" || reply.record.reference !== command.reference)
        throw new Error("Wrong owned reminder read.");
    } else if (command.kind === "payment_reminder_preference") {
      if (
        reply.state !== "reminder_preference" ||
        reply.requestId !== command.requestId ||
        reply.reference !== command.reference ||
        reply.preference.version !== command.version + 1 ||
        reply.preference.delivery !== command.delivery
      )
        throw new Error("Wrong reminder preference.");
    } else if (command.kind === "payment_receipt_preference") {
      if (
        reply.state !== "receipt_preference" ||
        reply.requestId !== command.requestId ||
        reply.reference !== command.reference ||
        reply.preference.version !== command.version + 1 ||
        reply.preference.delivery !== command.delivery
      )
        throw new Error("Wrong receipt preference.");
    } else {
      if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.requestId !== command.requestId
      )
        throw new Error("Wrong commit.");
      if (command.kind === "payment_create" || command.kind === "payment_renew") {
        if (
          reply.record.planId !== command.planId ||
          reply.record.planVersion !== command.planVersion ||
          reply.record.policyVersion !== command.policyVersion ||
          reply.record.version !== 1 ||
          reply.record.status !== "pending" ||
          reply.record.method !== "mpesa_till" ||
          reply.record.providerState !== null ||
          reply.record.receiptPreference.version !== 0 ||
          reply.record.receiptPreference.delivery !== reply.record.receiptDelivery ||
          (!reply.record.allowedMethods.manual && !reply.record.allowedMethods.paystack) ||
          (command.kind === "payment_renew" && reply.record.reference === command.reference)
        )
          throw new Error("Wrong agreement receipt.");
      } else if (
        reply.record.reference !== command.reference ||
        (command.kind === "payment_submit" &&
          (reply.record.version !== command.version + 1 ||
            reply.record.status !== "submitted" ||
            reply.record.method !== "mpesa_till" ||
            reply.record.providerState !== null ||
            !reply.record.allowedMethods.manual)) ||
        (command.kind !== "payment_submit" &&
          (reply.record.version !== 3 ||
            reply.record.method !== "mpesa_till" ||
            reply.record.status !== (command.kind === "payment_cancel" ? "cancelled" : "expired")))
      )
        throw new Error("Wrong transition receipt.");
    }
  }
  return reply;
}
