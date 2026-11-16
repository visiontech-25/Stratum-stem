import { describe, expect, it } from "vitest";
import { reviewRightsFulfillment, rightsFulfillmentScopes } from "./rights-fulfillment";

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
function manifest(requestType: "access" | "export" | "delete" = "delete") {
  return {
    schemaVersion: 1,
    requestType,
    requestVersion: 2,
    checkedAt: "2026-11-15T12:00:00Z",
    executor: id(1),
    reviewer: id(2),
    identityReviewReference: id(3),
    policyReviewReference: id(4),
    noticeEvidenceReference: id(5),
    entries: rightsFulfillmentScopes.map((scope, index) => ({
      scope,
      disposition: "not_held",
      evidenceReference: id(index + 20),
      lawfulBasisReference: null,
      performedAt: "2026-11-15T11:00:00Z",
      retentionDueAt: null,
      legalHold: false,
      pages: [],
    })),
  };
}
const now = new Date("2026-11-15T12:00:00Z");
describe("rights fulfillment evidence review", () => {
  it.each(["access", "export", "delete"] as const)(
    "requires coverage of every %s custody location",
    (kind) => {
      const input = manifest(kind);
      expect(reviewRightsFulfillment(input, now).state).toBe("ready_for_independent_review");
      const incomplete = { ...input, entries: input.entries.slice(0, 9) };
      expect(reviewRightsFulfillment(incomplete, now).issues).toHaveLength(9);
    },
  );
  it("rejects duplicate scopes, reused receipts and status-only completion", () => {
    const input = manifest();
    input.entries[1] = { ...input.entries[0] };
    expect(reviewRightsFulfillment(input, now).state).toBe("blocked");
    const reused = manifest();
    reused.entries[1].evidenceReference = reused.entries[0].evidenceReference;
    expect(reviewRightsFulfillment(reused, now).issues).toContainEqual({
      scope: "contacts",
      reason: "reused_action_evidence",
    });
    expect(() => reviewRightsFulfillment({ ...manifest(), status: "completed" }, now)).toThrow();
  });
  it("blocks unperformed actions, future evidence and missing independent review/notice", () => {
    const input = manifest();
    const result = reviewRightsFulfillment(
      {
        ...input,
        reviewer: input.executor,
        noticeEvidenceReference: null,
        checkedAt: "2026-11-16T12:00:00Z",
        entries: [{ ...input.entries[0], performedAt: null }, ...input.entries.slice(1)],
      },
      now,
    );
    expect(result.state).toBe("blocked");
    expect(result.issues.map((item) => item.reason)).toEqual(
      expect.arrayContaining([
        "future_snapshot",
        "independent_reviewer_required",
        "customer_notice_evidence_required",
        "actual_action_evidence_required",
      ]),
    );
  });
  it("requires due reviewed retention, actual erasure and no legal hold", () => {
    const input = manifest();
    const erased = {
      ...input.entries[0],
      disposition: "erased",
      lawfulBasisReference: id(90),
      retentionDueAt: "2026-11-14T12:00:00Z",
    };
    const review = (patch = {}) =>
      reviewRightsFulfillment(
        {
          ...input,
          entries: [{ ...erased, ...patch }, ...input.entries.slice(1)],
        },
        now,
      );
    expect(review().state).toBe("ready_for_independent_review");
    expect(review({ legalHold: true }).state).toBe("blocked");
    expect(review({ retentionDueAt: "2026-11-16T12:00:00Z" }).state).toBe("blocked");
    expect(review({ disposition: "released" }).state).toBe("blocked");
  });
  it("requires a complete ordered released-page chain for access/export", () => {
    const input = manifest("export");
    const page = {
      disclosureId: id(91),
      releaseId: id(92),
      pageDigest: "a".repeat(64),
      after: null,
      next: null,
    };
    const review = (pages: unknown[]) =>
      reviewRightsFulfillment(
        {
          ...input,
          entries: [
            { ...input.entries[0], disposition: "released", pages },
            ...input.entries.slice(1),
          ],
        },
        now,
      );
    expect(review([page]).state).toBe("ready_for_independent_review");
    expect(review([]).state).toBe("blocked");
    expect(review([{ ...page, next: id(93) }]).state).toBe("blocked");
    expect(review([{ ...page, after: id(93) }]).state).toBe("blocked");
    expect(review([page, page]).state).toBe("blocked");
  });
  it("keeps documented retention exceptions honest and rejects raw private fields", () => {
    const input = manifest();
    const retained = {
      ...input.entries[0],
      disposition: "retained_exception",
      legalHold: true,
      lawfulBasisReference: id(94),
    };
    expect(
      reviewRightsFulfillment({ ...input, entries: [retained, ...input.entries.slice(1)] }, now)
        .state,
    ).toBe("ready_for_independent_review");
    expect(
      reviewRightsFulfillment(
        {
          ...input,
          entries: [{ ...retained, lawfulBasisReference: null }, ...input.entries.slice(1)],
        },
        now,
      ).state,
    ).toBe("blocked");
    expect(() =>
      reviewRightsFulfillment({ ...input, customerEmail: "private@example.invalid" }, now),
    ).toThrow();
  });
});
