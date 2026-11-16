import { z } from "zod";

/** Fixed native disclosure scopes and external custody locations that need an explicit disposition.
 * A location with no data still needs documented search evidence; absence cannot be inferred from an empty UI.
 */
export const rightsFulfillmentScopes = [
  "profile",
  "contacts",
  "consent",
  "acceptance",
  "support",
  "support_events",
  "rights",
  "payments",
  "service_closure",
  "auth",
  "storage",
  "mail",
  "payment_provider",
  "calendar_booking",
  "logs",
  "backups",
  "recipient_copies",
  "analytics",
] as const;
const nativeScopes = new Set<string>(rightsFulfillmentScopes.slice(0, 9));
const singletonScopes = new Set(["profile", "contacts", "service_closure"]);
const receipt = z.string().uuid();
const instant = z
  .string()
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const pageReceipt = z.strictObject({
  disclosureId: receipt,
  releaseId: receipt,
  pageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  after: receipt.nullable(),
  next: receipt.nullable(),
});
/** Evidence-only manifest. References are opaque private-registry UUIDs, never credentials, raw data or transaction codes.
 * This schema validates coverage claims; actual native receipts and processor actions require independent review.
 */
export const rightsFulfillmentManifest = z.strictObject({
  schemaVersion: z.literal(1),
  requestType: z.enum(["access", "export", "delete"]),
  requestVersion: z.number().int().min(1).max(999999999999998),
  checkedAt: instant,
  executor: receipt,
  reviewer: receipt,
  identityReviewReference: receipt,
  policyReviewReference: receipt,
  noticeEvidenceReference: receipt.nullable(),
  entries: z
    .array(
      z.strictObject({
        scope: z.enum(rightsFulfillmentScopes),
        disposition: z.enum([
          "pending",
          "released",
          "erased",
          "anonymized",
          "not_held",
          "retained_exception",
        ]),
        evidenceReference: receipt.nullable(),
        lawfulBasisReference: receipt.nullable(),
        performedAt: instant.nullable(),
        retentionDueAt: instant.nullable(),
        legalHold: z.boolean(),
        pages: z.array(pageReceipt).max(200),
      }),
    )
    .max(rightsFulfillmentScopes.length),
});

/** Checks purpose, complete page chains, actual-action timestamps, reviewed retention and holds without mutating data.
 * @param input Unknown bounded evidence manifest; malformed input throws a validation error.
 * @param observedAt Trusted current instant; invalid/non-finite dates throw, and future evidence stays blocked.
 * @returns Finite coverage issues or readiness for independent review. It never returns completed or authorizes erasure.
 */
export function reviewRightsFulfillment(input: unknown, observedAt = new Date()) {
  if (!Number.isFinite(observedAt.getTime())) throw new Error("Current review time required.");
  const manifest = rightsFulfillmentManifest.parse(input);
  const issues: { scope: (typeof rightsFulfillmentScopes)[number] | "request"; reason: string }[] =
    [];
  const issue = (scope: (typeof issues)[number]["scope"], reason: string) =>
    issues.push({ scope, reason });
  if (Date.parse(manifest.checkedAt) > observedAt.getTime()) issue("request", "future_snapshot");
  if (manifest.executor === manifest.reviewer) issue("request", "independent_reviewer_required");
  if (manifest.identityReviewReference === manifest.policyReviewReference)
    issue("request", "distinct_identity_and_policy_reviews_required");
  if (!manifest.noticeEvidenceReference) issue("request", "customer_notice_evidence_required");
  const evidenceIds = new Set<string>();
  const disclosureIds = new Set<string>();
  const releaseIds = new Set<string>();
  for (const scope of rightsFulfillmentScopes) {
    const entries = manifest.entries.filter((entry) => entry.scope === scope);
    if (entries.length !== 1) {
      issue(scope, entries.length ? "duplicate_scope" : "missing_scope");
      continue;
    }
    const entry = entries[0];
    if (entry.disposition === "pending") issue(scope, "action_pending");
    if (!entry.evidenceReference || !entry.performedAt)
      issue(scope, "actual_action_evidence_required");
    if (entry.evidenceReference) {
      if (evidenceIds.has(entry.evidenceReference)) issue(scope, "reused_action_evidence");
      evidenceIds.add(entry.evidenceReference);
    }
    if (entry.performedAt && Date.parse(entry.performedAt) > Date.parse(manifest.checkedAt))
      issue(scope, "future_action");
    if (
      entry.disposition === "retained_exception" &&
      (!entry.lawfulBasisReference ||
        entry.lawfulBasisReference === entry.evidenceReference ||
        (!entry.legalHold && !entry.retentionDueAt))
    )
      issue(scope, "reviewed_exception_and_retention_required");
    const erasing = entry.disposition === "erased" || entry.disposition === "anonymized";
    if (manifest.requestType === "delete") {
      if (entry.disposition === "released") issue(scope, "disclosure_is_not_erasure");
      if (
        erasing &&
        (entry.legalHold ||
          !entry.retentionDueAt ||
          !entry.performedAt ||
          Date.parse(entry.retentionDueAt) > Date.parse(entry.performedAt) ||
          !entry.lawfulBasisReference ||
          entry.lawfulBasisReference === entry.evidenceReference)
      )
        issue(scope, "erasure_requires_due_policy_no_hold_and_distinct_basis");
      if (entry.pages.length) issue(scope, "disclosure_pages_do_not_prove_erasure");
    } else {
      if (erasing) issue(scope, "erasure_does_not_fulfill_access_or_export");
      if (entry.disposition === "released" && nativeScopes.has(scope)) {
        if (!entry.pages.length || (singletonScopes.has(scope) && entry.pages.length !== 1))
          issue(scope, "complete_released_page_chain_required");
        entry.pages.forEach((page, index) => {
          const previous = index === 0 ? null : entry.pages[index - 1].next;
          if (
            page.after !== previous ||
            (index > 0 && previous === null) ||
            (index === entry.pages.length - 1 && page.next !== null)
          )
            issue(scope, "incomplete_or_unordered_page_chain");
          if (disclosureIds.has(page.disclosureId) || releaseIds.has(page.releaseId))
            issue(scope, "reused_page_receipt");
          disclosureIds.add(page.disclosureId);
          releaseIds.add(page.releaseId);
        });
      } else if (entry.pages.length) issue(scope, "unexpected_disclosure_pages");
    }
  }
  return {
    state: issues.length ? ("blocked" as const) : ("ready_for_independent_review" as const),
    requestType: manifest.requestType,
    scopes: rightsFulfillmentScopes.length,
    issues,
  };
}
