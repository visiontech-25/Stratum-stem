import { afterEach, describe, expect, it, vi } from "vitest";
import {
  billingCommand,
  billingRecord,
  billingReply,
  completedRefundCommand,
} from "./billing-contract";
import { billingEvidenceCanChange, billingReceiptMatches } from "./billing-evidence-guards";

const reference = `pay_${"a".repeat(48)}`;
const refundedAt = "2026-11-10T12:00:00Z";
function evidence(method: "mpesa_till" | "paystack" = "paystack") {
  const manual = method === "mpesa_till";
  return billingRecord.parse({
    record: {
      reference,
      version: manual ? 3 : 1,
      status: manual ? "confirmed" : "pending",
      method,
      providerState: manual ? null : "verified_transfer",
      allowedMethods: { manual: true, paystack: true },
      purpose: "subscription",
      amountMinor: 150000,
      currency: "KES",
      planId: "11111111-1111-4111-8111-111111111111",
      planVersion: 1,
      planName: "Synthetic course",
      termsVersion: "v1",
      termsSummary: "Terms",
      policyVersion: "v1",
      timezone: "Africa/Nairobi",
      tillNumber: "123456",
      instructions: "Synthetic",
      periodPolicy: "Reviewed",
      refundPolicy: "Reviewed",
      lateTransferPolicy: "Reviewed",
      noticePreferencePolicy: "Account only",
      receiptDelivery: "account_only",
      receiptPreference: { version: 0, delivery: "account_only" },
      createdAt: "2026-11-01T12:00:00Z",
      dueAt: "2026-11-05T12:00:00Z",
      resolution: null,
      subscription: manual
        ? { startsAt: "2026-11-02T12:00:00Z", endsAt: "2026-12-02T12:00:00Z" }
        : null,
    },
    code: manual ? "ABCDEFGHIJ" : null,
    provider: manual
      ? null
      : {
          state: "verified_transfer",
          evidenceDigest: "b".repeat(64),
          amountMinor: 150000,
          currency: "KES",
          paidAt: "2026-11-02T12:00:00Z",
          verifiedAt: "2026-11-02T12:01:00Z",
          domain: "live",
        },
    decision: manual ? "confirmed" : null,
    notice: manual ? "account_only" : null,
    lateTransferHandling: null,
    refundHandling: null,
    resolutionEvidence: null,
  });
}
function command(version = 1) {
  return completedRefundCommand.parse({
    kind: "record_completed_refund",
    reference,
    version,
    amountMinor: 150000,
    currency: "KES",
    refundedAt,
    refundReference: "OUTGOING01",
    reviewReference: "Actual outgoing account record",
    recipientReviewReference: "Original customer recipient checked",
    conflictReviewReference: "Independent conflict review",
  });
}
function completed(before = evidence()) {
  return billingReply.parse({
    state: "committed",
    operation: "record_completed_refund",
    evidence: {
      ...before,
      record: {
        ...before.record,
        completedRefund: {
          amountMinor: 150000,
          currency: "KES",
          refundedAt,
          recordedAt: "2026-11-10T12:01:00Z",
        },
      },
      completedRefund: {
        amountMinor: 150000,
        currency: "KES",
        refundedAt,
        recordedAt: "2026-11-10T12:01:00Z",
        refundReference: "OUTGOING01",
        source: "operator_reviewed",
      },
    },
  });
}
afterEach(() => vi.useRealTimers());
describe("actual completed refunds", () => {
  it.each(["paystack", "mpesa_till"] as const)(
    "retains %s paid history and accepts the exact full receipt",
    (method) => {
      vi.useFakeTimers().setSystemTime(new Date("2026-11-15T12:00:00Z"));
      const before = evidence(method),
        request = command(before.record.version),
        reply = completed(before);
      expect(billingEvidenceCanChange(before, request)).toBe(true);
      expect(billingReceiptMatches(before, reply, request)).toBe(true);
      if (reply.state !== "committed") throw new Error("Missing fixture receipt");
      expect({ ...reply.evidence.record, completedRefund: null }).toEqual(before.record);
      expect(billingEvidenceCanChange(reply.evidence, request)).toBe(false);
    },
  );
  it("rejects unverified/test money, wrong amounts, future times and an unrelated payment", () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-11-15T12:00:00Z"));
    const before = evidence(),
      request = command();
    expect(
      billingEvidenceCanChange(
        billingRecord.parse({ ...before, provider: { ...before.provider, domain: "test" } }),
        request,
      ),
    ).toBe(false);
    expect(billingEvidenceCanChange(before, { ...request, amountMinor: 149999 })).toBe(false);
    expect(
      billingEvidenceCanChange(before, { ...request, refundedAt: "2026-11-01T12:00:00Z" }),
    ).toBe(false);
    expect(
      billingEvidenceCanChange(before, { ...request, refundedAt: "2026-11-16T12:00:00Z" }),
    ).toBe(false);
    expect(
      billingEvidenceCanChange(before, { ...request, reference: `pay_${"c".repeat(48)}` }),
    ).toBe(false);
  });
  it("rejects a receipt that silently changes the paid amount, service period or refund reference", () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-11-15T12:00:00Z"));
    const before = evidence("mpesa_till"),
      request = command(3),
      reply = completed(before);
    if (reply.state !== "committed") throw new Error("Missing fixture receipt");
    expect(
      billingReceiptMatches(
        before,
        {
          ...reply,
          evidence: {
            ...reply.evidence,
            record: { ...reply.evidence.record, amountMinor: 160000 },
          },
        },
        request,
      ),
    ).toBe(false);
    expect(
      billingReceiptMatches(
        before,
        {
          ...reply,
          evidence: { ...reply.evidence, record: { ...reply.evidence.record, subscription: null } },
        },
        request,
      ),
    ).toBe(false);
    expect(
      billingReceiptMatches(
        before,
        {
          ...reply,
          evidence: {
            ...reply.evidence,
            completedRefund: { ...reply.evidence.completedRefund!, refundReference: "OTHER00001" },
          },
        },
        request,
      ),
    ).toBe(false);
  });
  it("requires distinct reviews and rejects approval or provider-verified labels as completed evidence", () => {
    const request = command();
    expect(
      billingCommand.safeParse({ ...request, recipientReviewReference: request.reviewReference })
        .success,
    ).toBe(false);
    expect(
      billingReply.safeParse({
        state: "committed",
        operation: "record_completed_refund",
        evidence: {
          ...evidence(),
          completedRefund: {
            amountMinor: 150000,
            currency: "KES",
            refundedAt,
            recordedAt: "2026-11-09T12:01:00Z",
            refundReference: "OUTGOING01",
            source: "operator_reviewed",
          },
        },
      }).success,
    ).toBe(false);
  });
});
