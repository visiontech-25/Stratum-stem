import { describe, expect, it } from "vitest";
import { paymentCompletedRefund } from "./payment-contract";

const receipt = {
  amountMinor: 150000,
  currency: "KES",
  refundedAt: "2026-11-10T12:00:00Z",
  recordedAt: "2026-11-10T12:01:00Z",
};
describe("customer-safe completed refund", () => {
  it("accepts actual full-return facts", () => {
    expect(paymentCompletedRefund.parse(receipt)).toEqual(receipt);
  });
  it("rejects private transaction/reviewer data and invalid money/time", () => {
    for (const patch of [
      { refundReference: "PRIVATE" },
      { reviewReference: "PRIVATE" },
      { amountMinor: 0 },
      { amountMinor: 0.5 },
      { currency: "USD" },
      { recordedAt: "2026-11-10T11:59:00Z" },
    ])
      expect(paymentCompletedRefund.safeParse({ ...receipt, ...patch }).success).toBe(false);
  });
});
