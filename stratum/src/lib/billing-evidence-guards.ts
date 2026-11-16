import {
  billingResolutionCommand,
  type BillingCommand,
  type BillingReply,
} from "./billing-contract";
import type { z } from "zod";

type Evidence = NonNullable<Extract<BillingReply, { state: "record" }>["evidence"]>;
type ResolutionCommand = z.infer<typeof billingResolutionCommand>;
/** Checks retained live collection availability for a full refund preread.
 * @param evidence Validated private billing record; native payer/conflict/MFA checks remain authoritative.
 * @returns False for test, unpaid or already refunded records. This never establishes money movement.
 */
export function billingHasRefundableCollection(evidence: Evidence): boolean {
  if (evidence.completedRefund !== null || evidence.record.resolution?.state === "refund_recorded")
    return false;
  return evidence.record.method === "paystack"
    ? evidence.provider?.domain === "live"
    : evidence.record.resolution !== null || evidence.record.status === "confirmed";
}
/** Narrows only the three fixed append-only manual-resolution operations. */
export function isBillingResolution(command: BillingCommand): command is ResolutionCommand {
  return (
    command.kind === "review_transfer" ||
    command.kind === "authorize_refund" ||
    command.kind === "record_refund"
  );
}
/** Presentation preread only; native locks, authority, actual account evidence and independent reviewers remain authoritative. */
export function billingEvidenceCanChange(evidence: Evidence, command: BillingCommand): boolean {
  const record = evidence.record;
  if (record.reference !== command.reference || record.version !== command.version) return false;
  if (command.kind === "record_completed_refund") {
    if (!billingHasRefundableCollection(evidence)) return false;
    const collection =
      evidence.provider?.domain === "live"
        ? evidence.provider
        : (record.resolution ?? (record.status === "confirmed" ? record : null));
    return (
      evidence.completedRefund === null &&
      record.resolution?.state !== "refund_recorded" &&
      collection !== null &&
      command.amountMinor === collection.amountMinor &&
      command.currency === record.currency &&
      Date.parse(command.refundedAt) >=
        Date.parse("paidAt" in collection ? collection.paidAt : record.createdAt) &&
      Date.parse(command.refundedAt) <= Date.now()
    );
  }
  if (isBillingResolution(command)) {
    if (
      record.method !== "mpesa_till" ||
      evidence.provider !== null ||
      record.subscription !== null ||
      !["submitted", "rejected", "cancelled", "expired"].includes(record.status) ||
      !record.allowedMethods.manual ||
      (record.resolution?.version ?? 0) !== command.resolutionVersion
    )
      return false;
    if (command.kind === "review_transfer")
      return (
        command.tillNumber === record.tillNumber &&
        Date.parse(command.paidAt) >= Date.parse(record.createdAt) &&
        Date.parse(command.paidAt) <= Date.now()
      );
    if (!evidence.refundHandling || !record.resolution || !evidence.resolutionEvidence)
      return false;
    return (
      command.kind === "authorize_refund" ||
      (command.amountMinor === record.resolution.amountMinor &&
        Date.parse(command.refundedAt) >= Date.parse(record.resolution.paidAt) &&
        Date.parse(command.refundedAt) <= Date.now())
    );
  }
  if (evidence.decision !== null || record.resolution !== null) return false;
  if (command.kind !== "reject") {
    const paid = Date.parse(command.paidAt),
      due = Date.parse(record.dueAt);
    if (command.kind === "confirm_late" || command.kind === "activate_paystack_late") {
      if (
        !evidence.lateTransferHandling ||
        paid <= due ||
        paid > due + evidence.lateTransferHandling.maximumMinutes * 60000
      )
        return false;
    } else if (paid > due) return false;
  }
  if (command.kind === "activate_paystack" || command.kind === "activate_paystack_late")
    return (
      record.status === "pending" &&
      record.method === "paystack" &&
      record.providerState === "verified_transfer" &&
      evidence.code === null &&
      evidence.provider?.domain === "live" &&
      evidence.provider.evidenceDigest === command.evidenceDigest &&
      evidence.provider.amountMinor === command.amountMinor &&
      evidence.provider.currency === command.currency &&
      evidence.provider.paidAt === command.paidAt
    );
  return (
    record.status === "submitted" &&
    record.method === "mpesa_till" &&
    evidence.code !== null &&
    evidence.provider === null &&
    (command.kind === "reject" ||
      (command.code === evidence.code &&
        command.amountMinor === record.amountMinor &&
        command.tillNumber === record.tillNumber &&
        command.currency === record.currency))
  );
}
/** Checks an exact mutation receipt against captured immutable evidence before COMMIT or presentation.
 * Returns false for changed original history, unintended periods, mismatched resolution facts or notice decisions.
 * Native completion review is operator evidence, not a browser-supplied proof or money-sending operation.
 */
export function billingReceiptMatches(
  before: Evidence,
  reply: BillingReply,
  command: BillingCommand,
): boolean {
  if (reply.state !== "committed" || reply.operation !== command.kind) return false;
  const after = reply.evidence;
  if (
    after.code !== before.code ||
    JSON.stringify(after.provider) !== JSON.stringify(before.provider) ||
    JSON.stringify(after.lateTransferHandling) !== JSON.stringify(before.lateTransferHandling) ||
    JSON.stringify(after.refundHandling) !== JSON.stringify(before.refundHandling)
  )
    return false;
  if (command.kind === "record_completed_refund") {
    const refund = after.completedRefund;
    return (
      billingEvidenceCanChange(before, command) &&
      refund !== null &&
      refund.amountMinor === command.amountMinor &&
      refund.currency === command.currency &&
      refund.refundReference === command.refundReference &&
      refund.source === "operator_reviewed" &&
      Date.parse(refund.refundedAt) === Date.parse(command.refundedAt) &&
      Date.parse(refund.recordedAt) >= Date.parse(refund.refundedAt) &&
      after.decision === before.decision &&
      after.notice === before.notice &&
      JSON.stringify(after.record.completedRefund) ===
        JSON.stringify({
          amountMinor: refund.amountMinor,
          currency: refund.currency,
          refundedAt: refund.refundedAt,
          recordedAt: refund.recordedAt,
        }) &&
      JSON.stringify({ ...after.record, completedRefund: before.record.completedRefund }) ===
        JSON.stringify(before.record) &&
      JSON.stringify(after.resolutionEvidence) === JSON.stringify(before.resolutionEvidence)
    );
  }
  if (JSON.stringify(after.completedRefund) !== JSON.stringify(before.completedRefund))
    return false;
  if (isBillingResolution(command)) {
    const resolution = after.record.resolution;
    if (
      !resolution ||
      resolution.version !== command.resolutionVersion + 1 ||
      after.decision !== before.decision ||
      after.notice !== before.notice ||
      JSON.stringify({ ...after.record, resolution: before.record.resolution }) !==
        JSON.stringify(before.record)
    )
      return false;
    if (command.kind === "review_transfer")
      return (
        resolution.state === "transfer_reviewed" &&
        resolution.amountMinor === command.amountMinor &&
        resolution.currency === command.currency &&
        Date.parse(resolution.paidAt) === Date.parse(command.paidAt) &&
        resolution.refundedAt === null &&
        after.resolutionEvidence?.code === command.code &&
        after.resolutionEvidence.tillNumber === command.tillNumber &&
        after.resolutionEvidence.refundCode === null
      );
    if (
      !before.record.resolution ||
      !before.resolutionEvidence ||
      !after.resolutionEvidence ||
      after.resolutionEvidence.code !== before.resolutionEvidence.code ||
      after.resolutionEvidence.tillNumber !== before.resolutionEvidence.tillNumber ||
      JSON.stringify({
        ...resolution,
        version: before.record.resolution.version,
        state: before.record.resolution.state,
        refundedAt: before.record.resolution.refundedAt,
      }) !== JSON.stringify(before.record.resolution)
    )
      return false;
    return command.kind === "authorize_refund"
      ? resolution.state === "refund_authorized" && after.resolutionEvidence.refundCode === null
      : resolution.state === "refund_recorded" &&
          after.resolutionEvidence.refundCode === command.refundCode &&
          resolution.amountMinor === command.amountMinor &&
          resolution.currency === command.currency &&
          resolution.refundedAt !== null &&
          Date.parse(resolution.refundedAt) === Date.parse(command.refundedAt);
  }
  return (
    after.record.version === 3 &&
    after.record.status === (command.kind === "reject" ? "rejected" : "confirmed") &&
    after.decision === after.record.status &&
    after.record.resolution === null &&
    after.resolutionEvidence === null &&
    after.notice ===
      (before.record.receiptPreference.delivery === "verified_email" ? "queued" : "account_only") &&
    JSON.stringify({
      ...after.record,
      status: before.record.status,
      version: before.record.version,
      subscription: before.record.subscription,
    }) === JSON.stringify(before.record) &&
    (command.kind === "reject" ||
      (after.record.subscription !== null &&
        Date.parse(after.record.subscription.startsAt) === Date.parse(command.periodStartsAt) &&
        Date.parse(after.record.subscription.endsAt) === Date.parse(command.periodEndsAt)))
  );
}
