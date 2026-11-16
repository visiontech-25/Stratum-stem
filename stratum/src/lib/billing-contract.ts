import { z } from "zod";
import { ownedPayment, paymentReference } from "../server/backend/contracts/payment";

const plain = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
const instant = z
  .string()
  .datetime({ offset: true })
  .max(64)
  .refine((value) => Number.isFinite(Date.parse(value)));
const base = {
  reference: paymentReference,
  version: z.literal(2),
  reviewReference: plain(200),
  conflictReviewReference: plain(200),
};
const providerBase = {
  reference: paymentReference,
  version: z.literal(1),
  reviewReference: plain(200),
  conflictReviewReference: plain(200),
};
/** Explicit retained late-activation window, in minutes after dueAt; absent history never grants permission. */
export const billingLateTransferHandling = z.strictObject({
  rule: z.literal("reviewed_calendar_month"),
  maximumMinutes: z.number().int().min(1).max(43200),
});
const resolutionBase = {
  reference: paymentReference,
  version: z.union([z.literal(2), z.literal(3)]),
  resolutionVersion: z.number().int().min(0).max(2),
  reviewReference: plain(200),
  conflictReviewReference: plain(200),
};
/** Records an actual full outgoing refund against retained paid evidence; never sends money.
 * Amount is positive integer KES minor units; native comparison binds it to the original collection.
 * References identify separate actual account/recipient/conflict reviews, not browser proof.
 */
export const completedRefundCommand = z
  .strictObject({
    kind: z.literal("record_completed_refund"),
    reference: paymentReference,
    version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    refundedAt: instant,
    refundReference: plain(200),
    reviewReference: plain(200),
    recipientReviewReference: plain(200),
    conflictReviewReference: plain(200),
  })
  .refine(
    (value) =>
      new Set([
        value.reviewReference,
        value.recipientReviewReference,
        value.conflictReviewReference,
      ]).size === 3,
  );

/** Private operator-reviewed full refund receipt. A completed transfer is distinct from approval.
 * UTC/offset instants retain occurrence and recording separately; no source is labelled provider-verified.
 */
export const completedRefundReceipt = z
  .strictObject({
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    refundedAt: instant,
    recordedAt: instant,
    refundReference: plain(200),
    source: z.literal("operator_reviewed"),
  })
  .refine((value) => Date.parse(value.recordedAt) >= Date.parse(value.refundedAt));
/** Finite manual evidence/refund operations, never sending money or changing original agreement/reconciliation history. */
export const billingResolutionCommand = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("review_transfer"),
      ...resolutionBase,
      resolutionVersion: z.literal(0),
      code: z.string().regex(/^[A-Z0-9]{10}$/),
      amountMinor: z.number().int().min(1).max(100000000),
      currency: z.literal("KES"),
      tillNumber: z.string().regex(/^[0-9]{5,10}$/),
      paidAt: instant,
      payerReviewReference: plain(200),
    })
    .refine(
      (value) =>
        new Set([value.reviewReference, value.conflictReviewReference, value.payerReviewReference])
          .size === 3,
    ),
  z
    .strictObject({
      kind: z.literal("authorize_refund"),
      ...resolutionBase,
      resolutionVersion: z.literal(1),
      policyReviewReference: plain(200),
    })
    .refine(
      (value) =>
        new Set([value.reviewReference, value.conflictReviewReference, value.policyReviewReference])
          .size === 3,
    ),
  z
    .strictObject({
      kind: z.literal("record_refund"),
      ...resolutionBase,
      resolutionVersion: z.literal(2),
      refundCode: z.string().regex(/^[A-Z0-9]{10}$/),
      refundedAt: instant,
      amountMinor: z.number().int().min(1).max(100000000),
      currency: z.literal("KES"),
      recipientReviewReference: plain(200),
    })
    .refine(
      (value) =>
        new Set([
          value.reviewReference,
          value.conflictReviewReference,
          value.recipientReviewReference,
        ]).size === 3,
    ),
]);
/** Fixed reconciliation commands. Late variants bind the original explicit window; resolutions preserve unactivated history. */
export const billingCommand = z.discriminatedUnion("kind", [
  completedRefundCommand,
  z
    .strictObject({
      kind: z.literal("confirm"),
      ...base,
      code: z.string().regex(/^[A-Z0-9]{10}$/),
      amountMinor: z.number().int().min(1).max(100000000),
      currency: z.literal("KES"),
      tillNumber: z.string().regex(/^[0-9]{5,10}$/),
      paidAt: instant,
      periodStartsAt: instant,
      periodEndsAt: instant,
      periodReviewReference: plain(200),
    })
    .refine(
      (value) =>
        Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt) &&
        new Set([value.reviewReference, value.conflictReviewReference, value.periodReviewReference])
          .size === 3,
    ),
  z
    .strictObject({
      kind: z.literal("reject"),
      ...base,
      reason: z.enum([
        "record_not_found",
        "details_mismatch",
        "duplicate_transfer",
        "outside_due_policy",
      ]),
    })
    .refine((value) => value.reviewReference !== value.conflictReviewReference),
  z
    .strictObject({
      kind: z.literal("activate_paystack"),
      ...providerBase,
      evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
      amountMinor: z.number().int().min(1).max(100000000),
      currency: z.literal("KES"),
      paidAt: instant,
      periodStartsAt: instant,
      periodEndsAt: instant,
      periodReviewReference: plain(200),
    })
    .refine(
      (value) =>
        Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt) &&
        new Set([value.reviewReference, value.conflictReviewReference, value.periodReviewReference])
          .size === 3,
    ),
  z
    .strictObject({
      kind: z.literal("confirm_late"),
      ...base,
      code: z.string().regex(/^[A-Z0-9]{10}$/),
      amountMinor: z.number().int().min(1).max(100000000),
      currency: z.literal("KES"),
      tillNumber: z.string().regex(/^[0-9]{5,10}$/),
      paidAt: instant,
      periodStartsAt: instant,
      periodEndsAt: instant,
      periodReviewReference: plain(200),
      lateReviewReference: plain(200),
    })
    .refine(
      (value) =>
        Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt) &&
        new Set([
          value.reviewReference,
          value.conflictReviewReference,
          value.periodReviewReference,
          value.lateReviewReference,
        ]).size === 4,
    ),
  z
    .strictObject({
      kind: z.literal("activate_paystack_late"),
      ...providerBase,
      evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
      amountMinor: z.number().int().min(1).max(100000000),
      currency: z.literal("KES"),
      paidAt: instant,
      periodStartsAt: instant,
      periodEndsAt: instant,
      periodReviewReference: plain(200),
      lateReviewReference: plain(200),
    })
    .refine(
      (value) =>
        Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt) &&
        new Set([
          value.reviewReference,
          value.conflictReviewReference,
          value.periodReviewReference,
          value.lateReviewReference,
        ]).size === 4,
    ),
  billingResolutionCommand,
]);
/** Explicit purpose-bound staff read, with retained reference-only keyset continuation. */
export const billingReadCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list"), after: paymentReference.nullable() }),
  z.strictObject({ kind: z.literal("record"), reference: paymentReference }),
]);
/** Minimal staff-only retained provider evidence; digest binds the full native evidence without disclosing provider IDs or contacts. */
const providerEvidence = z
  .strictObject({
    state: z.literal("verified_transfer"),
    evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/),
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    paidAt: instant,
    verifiedAt: instant,
    domain: z.enum(["live", "test"]),
  })
  .refine((value) => Date.parse(value.verifiedAt) >= Date.parse(value.paidAt));
/** Narrow billing evidence. Codes and provider evidence are staff-only; customer/actor/email/provider IDs stay private.
 * Notice outcomes distinguish provider acceptance, reported destination-server delivery and negative evidence, never inbox placement.
 */
export const billingRecord = z
  .strictObject({
    record: ownedPayment,
    completedRefund: completedRefundReceipt.nullable().default(null),
    code: z
      .string()
      .regex(/^[A-Z0-9]{10}$/)
      .nullable(),
    provider: providerEvidence.nullable(),
    lateTransferHandling: billingLateTransferHandling.nullable(),
    refundHandling: z
      .strictObject({ rule: z.literal("reviewed_full_unactivated_manual") })
      .nullable(),
    resolutionEvidence: z
      .strictObject({
        code: z.string().regex(/^[A-Z0-9]{10}$/),
        tillNumber: z.string().regex(/^[0-9]{5,10}$/),
        refundCode: z
          .string()
          .regex(/^[A-Z0-9]{10}$/)
          .nullable(),
      })
      .nullable(),
    decision: z.enum(["confirmed", "rejected"]).nullable(),
    notice: z
      .enum([
        "account_only",
        "queued",
        "attempted_unknown",
        "provider_accepted",
        "provider_delivered",
        "failed",
        "bounced",
        "complained",
      ])
      .nullable(),
  })
  .refine(
    (value) =>
      (value.record.method === "mpesa_till"
        ? (value.code !== null) ===
            ["submitted", "confirmed", "rejected"].includes(value.record.status) &&
          value.provider === null
        : value.code === null &&
          (value.provider !== null) === (value.record.providerState === "verified_transfer") &&
          (!value.provider ||
            (value.provider.amountMinor === value.record.amountMinor &&
              value.provider.currency === value.record.currency))) &&
      (value.decision === null
        ? value.notice === null &&
          ["pending", "submitted", "cancelled", "expired"].includes(value.record.status)
        : value.decision === value.record.status &&
          (value.record.receiptPreference.delivery === "account_only"
            ? value.notice === "account_only"
            : value.notice !== null && value.notice !== "account_only")) &&
      (value.record.resolution !== null) === (value.resolutionEvidence !== null) &&
      (!value.resolutionEvidence ||
        (value.resolutionEvidence.refundCode !== null) ===
          (value.record.resolution?.state === "refund_recorded")),
  );
/** Native staff receipts do not establish provider mail delivery or physical service provision. */
export const billingReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("listed"),
    records: z.array(ownedPayment).max(30),
    next: paymentReference.nullable(),
  }),
  z.strictObject({ state: z.literal("record"), evidence: billingRecord.nullable() }),
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum([
      "confirm",
      "reject",
      "activate_paystack",
      "confirm_late",
      "activate_paystack_late",
      "review_transfer",
      "authorize_refund",
      "record_refund",
      "record_completed_refund",
    ]),
    evidence: billingRecord,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** V4 record selectors for the private sheet/cost history, never authority. */
const sheetId = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const money = z.string().regex(/^(0|[1-9][0-9]{0,14})$/);
const signedMoney = z.string().regex(/^(0|-?[1-9][0-9]{0,14})$/);
/** Explicit half-open instant range; timezone is for presentation, not inferred boundaries. */
export const billingSheetFilter = z
  .strictObject({
    from: instant,
    to: instant,
    timezone: plain(80).refine((value) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }),
    method: z.enum(["mpesa_till", "paystack", "paystack_card", "paystack_mobile_money"]).nullable(),
    status: z
      .enum(["pending", "submitted", "confirmed", "rejected", "cancelled", "expired"])
      .nullable(),
  })
  .refine(
    (value) =>
      Date.parse(value.to) > Date.parse(value.from) &&
      Date.parse(value.to) - Date.parse(value.from) <= 366 * 86400000,
  );
/** Supplied recorded costs only. Zero corrects/voids prior evidence; it is not proof of no costs. */
export const billingCostFields = z
  .strictObject({
    category: z.enum(["processor_fee", "hardware", "transport", "venue", "other"]),
    amountMinor: z.number().int().min(0).max(100000000),
    paymentReference: paymentReference.nullable(),
    occurredAt: instant,
    note: plain(500),
    reviewReference: plain(200),
  })
  .refine((value) => (value.category === "processor_fee") === (value.paymentReference !== null));
/** Exact append-only cost version; native cofounder authority and fresh own TOTP are required. */
export const billingCostCommand = z
  .strictObject({
    kind: z.literal("cost_save"),
    id: sheetId,
    version: z.number().int().min(0).max(99),
    fields: billingCostFields,
  })
  .refine((value) => value.version !== 0 || value.fields.amountMinor > 0);
/** Explicit fixed sheet/export, cost-list and exact cost preread selectors. Export is one bounded snapshot, not page traversal. */
export const billingSheetRead = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("sheet"),
    after: sheetId.nullable(),
    filter: billingSheetFilter,
  }),
  z.strictObject({ kind: z.literal("sheet_export"), filter: billingSheetFilter }),
  z.strictObject({ kind: z.literal("costs"), after: sheetId.nullable() }),
  z.strictObject({ kind: z.literal("cost_record"), id: sheetId }),
]);
const costRecord = z.strictObject({
  id: sheetId,
  version: z.number().int().min(1).max(100),
  fields: billingCostFields,
  recordedAt: instant,
});
const sheetRow = z
  .strictObject({
    id: sheetId,
    reference: paymentReference,
    createdAt: instant,
    accountName: z.string().min(1).max(120),
    collectionReference: z
      .string()
      .regex(/^(?:[A-Z0-9]{10}|[1-9][0-9]{0,19})$/)
      .nullable(),
    collectionRecordedAt: instant.nullable(),
    refundReference: z
      .string()
      .regex(/^[A-Z0-9]{10}$/)
      .nullable(),
    refundRecordedAt: instant.nullable(),
    refundSource: z.literal("operator_reviewed").nullable(),
    method: z.enum(["mpesa_till", "paystack", "paystack_card", "paystack_mobile_money"]),
    status: z.enum(["pending", "submitted", "confirmed", "rejected", "cancelled", "expired"]),
    agreementMinor: money,
    collectionMinor: money.nullable(),
    paidAt: instant.nullable(),
    collectionSource: z.enum(["provider_verified", "operator_reviewed"]).nullable(),
    refundMinor: money.nullable(),
    refundedAt: instant.nullable(),
    refundState: z.enum([
      "not_recorded",
      "transfer_reviewed",
      "refund_authorized",
      "refund_recorded",
    ]),
  })
  .refine(
    (value) =>
      (value.collectionMinor !== null) === (value.paidAt !== null) &&
      (value.collectionMinor !== null) === (value.collectionSource !== null) &&
      (value.refundMinor !== null) === (value.refundedAt !== null) &&
      (value.refundState === "refund_recorded") === (value.refundMinor !== null) &&
      (value.collectionMinor !== null) === (value.collectionReference !== null) &&
      (value.collectionMinor !== null) === (value.collectionRecordedAt !== null) &&
      (value.refundMinor !== null) === (value.refundReference !== null) &&
      (value.refundMinor !== null) === (value.refundRecordedAt !== null) &&
      (value.refundMinor !== null) === (value.refundSource !== null) &&
      (value.paidAt === null ||
        (value.collectionRecordedAt !== null &&
          Date.parse(value.collectionRecordedAt) >= Date.parse(value.paidAt))) &&
      (value.refundedAt === null ||
        (value.refundRecordedAt !== null &&
          Date.parse(value.refundRecordedAt) >= Date.parse(value.refundedAt))) &&
      (value.refundMinor === null ||
        (value.collectionMinor !== null &&
          BigInt(value.refundMinor) === BigInt(value.collectionMinor))),
  );
const sheetSummary = z.strictObject({
  matchedRecords: z.number().int().min(0).max(10000),
  unverifiedRecords: z.number().int().min(0).max(10000),
  agreementMinor: money,
  collectionMinor: money,
  refundMinor: money,
  netMinor: signedMoney,
  feeMinor: money,
  operatingMinor: money,
  recordedSurplusMinor: signedMoney.nullable(),
  coverage: z.literal("retained_evidence_only"),
  actualProfit: z.null(),
});
const exportedCost = z
  .strictObject({
    id: sheetId,
    version: z.number().int().min(1).max(100),
    category: z.enum(["processor_fee", "hardware", "transport", "venue", "other"]),
    amountMinor: money,
    paymentReference: paymentReference.nullable(),
    occurredAt: instant,
    recordedAt: instant,
  })
  .refine((value) => (value.category === "processor_fee") === (value.paymentReference !== null));
/** Native full-scope summary plus bounded page/export. Names are current account names, not verified payer identities.
 * Export costs exclude private review references and notes; all data shares one native statement snapshot.
 */
export const billingSheetReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("sheet"),
    filter: billingSheetFilter,
    asOf: instant,
    canWriteCosts: z.boolean(),
    records: z.array(sheetRow).max(30),
    next: sheetId.nullable(),
    summary: sheetSummary,
  }),
  z.strictObject({
    state: z.literal("sheet_export"),
    filter: billingSheetFilter,
    asOf: instant,
    snapshot: z.literal("single_statement"),
    records: z.array(sheetRow).max(10000),
    costs: z.array(exportedCost).max(10000),
    summary: sheetSummary,
  }),
  z.strictObject({
    state: z.literal("costs"),
    records: z.array(costRecord).max(30),
    next: sheetId.nullable(),
    canWrite: z.boolean(),
  }),
  z.strictObject({
    state: z.literal("cost_record"),
    record: costRecord.nullable(),
    canWrite: z.boolean(),
  }),
  z.strictObject({
    state: z.literal("cost_committed"),
    operation: z.literal("cost_save"),
    record: costRecord,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Private fixed report/cost selector; does not authorize financial access. */
export type BillingSheetRead = z.infer<typeof billingSheetRead>;
/** Cofounder-only exact cost command, separate from payment reconciliation. */
export type BillingCostCommand = z.infer<typeof billingCostCommand>;
/** Private reporting receipt; never forward to public/customer APIs. */
export type BillingSheetReply = z.infer<typeof billingSheetReply>;

/** Validates scope/order/arithmetic correspondence, not financial truth or cost completeness.
 * @param candidate Bounded native/HTTP receipt; errors suppress presentation/acknowledgement.
 * @param read Exact fixed request, including captured filter/cursor.
 * @returns Strict private read receipt; denied/unknown remains explicit.
 */
export function validateBillingSheetRead(
  candidate: unknown,
  read: BillingSheetRead,
): BillingSheetReply {
  const reply = billingSheetReply.parse(candidate);
  if (reply.state === "denied" || reply.state === "unknown") return reply;
  if (read.kind === "cost_record") {
    if (reply.state !== "cost_record" || (reply.record && reply.record.id !== read.id))
      throw new Error("Wrong cost record.");
    return reply;
  }
  if (read.kind === "sheet" || read.kind === "sheet_export") {
    if (
      reply.state !== read.kind ||
      (reply.state !== "sheet" && reply.state !== "sheet_export") ||
      JSON.stringify(reply.filter) !== JSON.stringify(read.filter)
    )
      throw new Error("Wrong report scope.");
    const total = reply.summary;
    if (
      total.unverifiedRecords > total.matchedRecords ||
      total.matchedRecords < reply.records.length ||
      BigInt(total.netMinor) !== BigInt(total.collectionMinor) - BigInt(total.refundMinor) ||
      (total.recordedSurplusMinor !== null) !==
        (read.filter.method === null && read.filter.status === null) ||
      (total.recordedSurplusMinor !== null &&
        BigInt(total.recordedSurplusMinor) !==
          BigInt(total.netMinor) - BigInt(total.feeMinor) - BigInt(total.operatingMinor)) ||
      reply.records.some(
        (row) =>
          (read.filter.method !== null && row.method !== read.filter.method) ||
          (read.filter.status !== null && row.status !== read.filter.status) ||
          ![row.createdAt, row.paidAt, row.refundedAt].some(
            (value) =>
              value !== null &&
              Date.parse(value) >= Date.parse(read.filter.from) &&
              Date.parse(value) < Date.parse(read.filter.to),
          ),
      )
    )
      throw new Error("Wrong report arithmetic or rows.");
  } else if (reply.state !== "costs") throw new Error("Wrong cost list.");
  if (reply.state === "sheet_export" && read.kind === "sheet_export") {
    const inRange = (value: string | null) =>
      value !== null &&
      Date.parse(value) >= Date.parse(read.filter.from) &&
      Date.parse(value) < Date.parse(read.filter.to);
    const exportedRecords = reply.records;
    const sum = (select: (row: (typeof exportedRecords)[number]) => string | null) =>
      exportedRecords.reduce((total, row) => total + BigInt(select(row) ?? "0"), 0n);
    const fees = reply.costs.reduce(
      (total, row) => total + (row.category === "processor_fee" ? BigInt(row.amountMinor) : 0n),
      0n,
    );
    const operating = reply.costs.reduce(
      (total, row) => total + (row.category !== "processor_fee" ? BigInt(row.amountMinor) : 0n),
      0n,
    );
    if (
      reply.records.length !== reply.summary.matchedRecords ||
      reply.records.filter((row) => row.collectionMinor === null).length !==
        reply.summary.unverifiedRecords ||
      sum((row) => (inRange(row.createdAt) ? row.agreementMinor : null)) !==
        BigInt(reply.summary.agreementMinor) ||
      sum((row) => (inRange(row.paidAt) ? row.collectionMinor : null)) !==
        BigInt(reply.summary.collectionMinor) ||
      sum((row) => (inRange(row.refundedAt) ? row.refundMinor : null)) !==
        BigInt(reply.summary.refundMinor) ||
      fees !== BigInt(reply.summary.feeMinor) ||
      operating !== BigInt(reply.summary.operatingMinor) ||
      reply.records.some((row, index) => index > 0 && row.id <= reply.records[index - 1].id) ||
      reply.costs.some(
        (row, index) =>
          !inRange(row.occurredAt) || (index > 0 && row.id <= reply.costs[index - 1].id),
      )
    )
      throw new Error("Incomplete or inconsistent export.");
    return reply;
  }
  if (
    (read.kind !== "sheet" && read.kind !== "costs") ||
    (reply.state !== "sheet" && reply.state !== "costs")
  )
    throw new Error("Wrong page.");
  if (
    reply.records.some(
      (row, index) =>
        (read.after !== null && row.id <= read.after) ||
        (index > 0 && row.id <= reply.records[index - 1].id),
    ) ||
    (reply.next !== null &&
      (reply.records.length !== 30 ||
        reply.next !== reply.records.at(-1)?.id ||
        reply.next === read.after))
  )
    throw new Error("Wrong report continuation.");
  return reply;
}
/** Matches only the exact appended cost command; original financial history is unaffected.
 * @param candidate Bounded private cost receipt; malformed shapes throw, mismatches return false.
 * @param command Exact validated cost id/expected version/fields.
 * @returns True only for the exact next committed version, never proof of real costs or completeness.
 */
export function billingCostReceiptMatches(
  candidate: unknown,
  command: BillingCostCommand,
): boolean {
  const reply = billingSheetReply.parse(candidate);
  return (
    reply.state === "cost_committed" &&
    reply.record.id === command.id &&
    reply.record.version === command.version + 1 &&
    JSON.stringify(reply.record.fields) === JSON.stringify(command.fields)
  );
}

/** Exact native Till reconciliation or retained-provider period activation; never arbitrary financial transitions. */
export type BillingCommand = z.infer<typeof billingCommand>;
/** Fixed bounded staff evidence selector, never ownership supplied by a browser. */
export type BillingReadCommand = z.infer<typeof billingReadCommand>;
/** Staff-only evidence; never forward this contract to the public application. */
export type BillingReply = z.infer<typeof billingReply>;
