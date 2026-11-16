import { z } from "zod";
import { ownedPayment } from "./payment";
const id = z.string().uuid();
const version = z.number().int().min(1).max(999999999999999);
const stamp = z
  .string()
  .max(64)
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const plain = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
/** Fixed same-customer disclosure scopes, including recorded service closure; excludes Auth/private staff and provider secrets. */
export const rightsPageScope = z.enum([
  "profile",
  "contacts",
  "consent",
  "acceptance",
  "support",
  "support_events",
  "rights",
  "payments",
  "service_closure",
]);
const entry = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("service_closure"),
    id,
    recordedAt: stamp,
    rightsRequestId: id,
    profileVersion: version,
  }),
  z.strictObject({
    kind: z.literal("profile"),
    id,
    recordedAt: stamp,
    version,
    accountType: z.enum(["parent", "student", "client"]),
    fullName: z.string().trim().min(1).max(120).refine(plain),
    companyName: z.string().trim().max(160).refine(plain).nullable(),
  }),
  z.strictObject({
    kind: z.literal("contacts"),
    id,
    recordedAt: stamp,
    version,
    email: z.string().min(3).max(320),
    phone: z.string().max(40).nullable(),
  }),
  z.strictObject({ kind: z.literal("payments"), id, recordedAt: stamp, record: ownedPayment }),
  z.strictObject({
    kind: z.literal("consent"),
    id,
    recordedAt: stamp,
    purpose: z.enum(["marketing", "analytics", "child_photo", "team_publication"]),
    granted: z.boolean(),
    noticeVersion: z.string().min(1).max(80),
  }),
  z.strictObject({
    kind: z.literal("acceptance"),
    id,
    recordedAt: stamp,
    acceptanceKind: z.enum(["terms", "privacy_acknowledgement"]),
    documentKind: z.enum(["terms", "privacy"]),
    documentVersion: z.string().min(1).max(80),
    title: z.string().max(200),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    kind: z.literal("support"),
    id,
    recordedAt: stamp,
    category: z.enum(["account", "service", "billing", "privacy", "other"]),
    message: z.string().min(10).max(4000),
    status: z.enum(["open", "in_progress", "resolved"]),
    version,
  }),
  z.strictObject({
    kind: z.literal("support_events"),
    id,
    recordedAt: stamp,
    reportId: id,
    eventKind: z.enum(["reply", "customer_reply", "status", "assign"]),
    text: z.string().min(1).max(4000).nullable(),
    version,
    status: z.enum(["open", "in_progress", "resolved"]),
  }),
  z.strictObject({
    kind: z.literal("rights"),
    id,
    recordedAt: stamp,
    requestType: z.enum(["access", "correction", "export", "delete"]),
    message: z.string().min(10).max(4000),
    status: z.enum(["received", "reviewing", "completed", "declined"]),
    version,
    updatedAt: stamp,
    decisionNotice: z.string().trim().min(10).max(2000).refine(plain).nullable(),
  }),
]);
/** Exact retained native page, at most 30 rows; no arbitrary fields or whole-account completeness claim. */
export const reviewedRightsPage = z
  .strictObject({ scope: rightsPageScope, entries: z.array(entry).max(30), next: id.nullable() })
  .refine(
    (page) =>
      new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
      page.entries.every(
        (row, index) =>
          row.kind === page.scope &&
          (index === 0 ||
            Date.parse(page.entries[index - 1].recordedAt) >= Date.parse(row.recordedAt)) &&
          (row.kind !== "profile" || row.companyName === null || row.accountType === "client") &&
          (row.kind !== "acceptance" ||
            (row.documentKind === "terms"
              ? row.acceptanceKind === "terms"
              : row.acceptanceKind === "privacy_acknowledgement")) &&
          (row.kind !== "support_events" ||
            ["reply", "customer_reply"].includes(row.eventKind) === (row.text !== null)) &&
          (row.kind !== "payments" || row.recordedAt === row.record.createdAt) &&
          (row.kind !== "rights" ||
            (Date.parse(row.updatedAt) >= Date.parse(row.recordedAt) &&
              (row.decisionNotice === null || ["completed", "declined"].includes(row.status)))),
      ) &&
      ((page.scope !== "profile" && page.scope !== "contacts") ||
        (page.entries.length === 1 && page.next === null)) &&
      (page.scope !== "service_closure" || (page.entries.length <= 1 && page.next === null)) &&
      new Set(
        page.entries.filter((row) => row.kind === "payments").map((row) => row.record.reference),
      ).size === page.entries.filter((row) => row.kind === "payments").length &&
      (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
  );
/** Customer-safe account release receipt; no private reviewer, review reference, challenge or contact. */
export const rightsAccountRelease = z.strictObject({
  id,
  disclosureId: id,
  requestVersion: version,
  pageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  notice: z.string().trim().min(10).max(2000).refine(plain),
  releasedAt: stamp,
});
/** One explicitly requested own retained page; next is a release cursor, not the source-data page cursor. */
export const customerRightsDeliveryReply = z
  .strictObject({
    state: z.literal("rights_delivery"),
    id,
    release: rightsAccountRelease.nullable(),
    page: reviewedRightsPage.nullable(),
    next: id.nullable(),
  })
  .refine(
    (reply) =>
      (reply.release === null) === (reply.page === null) &&
      (reply.next === null || (reply.release !== null && reply.next === reply.release.id)) &&
      (reply.page === null ||
        reply.page.entries.every(
          (row) => (row.kind !== "profile" && row.kind !== "contacts") || row.id === reply.id,
        )),
  );
