import { z } from "zod";
import { customerRightsDeliveryReply } from "./rights-page";

// customer-v1: independently copied public-safe contract; no database/provider authority.
const key = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const controls = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const name = z.string().trim().min(1).max(120).refine(controls);
const message = z.string().trim().min(10).max(4000).refine(controls);
const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const profile = {
  fullName: name,
  accountType: z.enum(["parent", "student", "client"]),
  companyName: z.string().trim().max(160).refine(controls).nullable(),
};
const acceptance = {
  termsId: key,
  termsDigest: digest,
  privacyId: key,
  privacyDigest: digest,
  policyVersion: z.string().min(1).max(80),
  acceptsTerms: z.literal(true),
  acknowledgesPrivacy: z.literal(true),
};
export const consentPurpose = z.enum(["marketing", "analytics", "child_photo", "team_publication"]);
/** Owned history scope/cursor only; native ownership selects rows, never a caller-supplied customer UUID. */
export const customerHistoryRequest = z.strictObject({
  scope: z.enum(["consent", "acceptance", "support", "rights"]),
  after: key.nullable(),
});
/** Same-owned report/cursor only; no customer identity or staff authority is accepted. */
export const customerThreadRequest = z.strictObject({ id: key, after: key.nullable() });
/** Fixed owned commands. Rights may explicitly close services with closeServices=true and the read profile
 * expectedVersion (positive safe integer); only a delete request may carry these fields. Old rights payloads
 * remain unchanged. Malformed/mismatched fields fail parsing; the native consumer checks access/version again.
 */
export const customerCommand = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("read"),
      history: customerHistoryRequest.optional(),
      thread: customerThreadRequest.optional(),
      rightsDelivery: z.strictObject({ id: key, after: key.nullable() }).optional(),
    })
    .refine(
      (command) =>
        [command.history, command.thread, command.rightsDelivery].filter(Boolean).length <= 1,
    ),
  z.strictObject({
    kind: z.literal("onboard"),
    requestId: key,
    ...profile,
    ...acceptance,
    declaresAdult: z.literal(true),
    marketing: z.boolean(),
    analytics: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("profile"),
    requestId: key,
    expectedVersion: version,
    fullName: name,
    companyName: profile.companyName,
  }),
  z.strictObject({ kind: z.literal("accept_terms"), requestId: key, ...acceptance }),
  z.strictObject({
    kind: z.literal("consent"),
    requestId: key,
    purpose: consentPurpose,
    noticeVersion: z.string().min(1).max(80),
    granted: z.boolean(),
  }),
  z
    .strictObject({
      kind: z.literal("support"),
      requestId: key,
      category: z.enum(["account", "service", "billing", "privacy", "other"]).optional(),
      message,
      id: key.optional(),
      version: version.max(999999999999998).optional(),
    })
    .refine((command) =>
      command.id !== undefined
        ? command.version !== undefined && command.category === undefined
        : command.category !== undefined && command.version === undefined,
    ),
  z
    .strictObject({
      kind: z.literal("rights"),
      requestId: key,
      requestType: z.enum(["access", "correction", "export", "delete"]),
      message,
      closeServices: z.literal(true).optional(),
      expectedVersion: version.optional(),
    })
    .refine((command) =>
      command.closeServices === true
        ? command.requestType === "delete" && command.expectedVersion !== undefined
        : command.expectedVersion === undefined,
    ),
  z.strictObject({ kind: z.literal("revoke_all"), requestId: key }),
]);
export type CustomerCommand = z.infer<typeof customerCommand>;
const legal = z.strictObject({
  id: key,
  version: z.string().min(1).max(80),
  title: z.string().max(200),
  body: z.string().max(100000),
  digest,
  effectiveAt: z.string().datetime({ offset: true }),
});
const policy = z.strictObject({
  version: z.string().max(80),
  notice: z.string().max(8000),
  consentNoticeVersion: z.string().max(80),
  terms: legal,
  privacy: legal,
});
const customer = z.strictObject({
  fullName: name,
  accountType: profile.accountType,
  companyName: profile.companyName,
  version,
  email: z.string().min(3).max(320),
  termsCurrent: z.boolean(),
  serviceAccess: z.enum(["active", "closed"]).optional(),
});
const consent = z.strictObject({
  purpose: consentPurpose,
  granted: z.boolean(),
  noticeVersion: z.string().max(80),
});
const report = z.strictObject({
  id: key,
  category: z.string().max(30),
  status: z.enum(["open", "in_progress", "resolved"]),
  createdAt: z.string().datetime({ offset: true }),
});
const rights = z.strictObject({
  id: key,
  requestType: z.enum(["access", "correction", "export", "delete"]),
  status: z.enum(["received", "reviewing", "completed", "declined"]),
  createdAt: z.string().datetime({ offset: true }),
});
/** Customer-owned immutable evidence and original request text only; never staff notes, assignments or raw identity review. */
export const customerHistoryReply = z
  .strictObject({
    state: z.literal("history"),
    scope: customerHistoryRequest.shape.scope,
    entries: z
      .array(
        z.discriminatedUnion("kind", [
          z.strictObject({
            kind: z.literal("consent"),
            id: key,
            recordedAt: z.string().datetime({ offset: true }),
            purpose: consentPurpose,
            granted: z.boolean(),
            noticeVersion: z.string().min(1).max(80),
          }),
          z.strictObject({
            kind: z.literal("acceptance"),
            id: key,
            recordedAt: z.string().datetime({ offset: true }),
            acceptanceKind: z.enum(["terms", "privacy_acknowledgement"]),
            documentKind: z.enum(["terms", "privacy"]),
            documentVersion: z.string().min(1).max(80),
            title: z.string().max(200),
            digest,
          }),
          z.strictObject({
            kind: z.literal("support"),
            id: key,
            recordedAt: z.string().datetime({ offset: true }),
            category: z.enum(["account", "service", "billing", "privacy", "other"]),
            message,
            status: report.shape.status,
            version,
          }),
          z.strictObject({
            kind: z.literal("rights"),
            id: key,
            recordedAt: z.string().datetime({ offset: true }),
            requestType: rights.shape.requestType,
            message,
            status: rights.shape.status,
            version: version.max(999999999999999),
            updatedAt: z.string().datetime({ offset: true }),
            decisionNotice: z.string().trim().min(10).max(2000).refine(controls).nullable(),
          }),
        ]),
      )
      .max(30),
    next: key.nullable(),
  })
  .refine(
    (page) =>
      page.entries.every(
        (entry, index) =>
          entry.kind === page.scope &&
          Number.isFinite(Date.parse(entry.recordedAt)) &&
          (index === 0 ||
            Date.parse(page.entries[index - 1].recordedAt) >= Date.parse(entry.recordedAt)) &&
          (entry.kind !== "rights" ||
            (Number.isFinite(Date.parse(entry.updatedAt)) &&
              Date.parse(entry.updatedAt) >= Date.parse(entry.recordedAt) &&
              (entry.decisionNotice === null ||
                entry.status === "declined" ||
                entry.status === "completed"))) &&
          (entry.kind !== "acceptance" ||
            (entry.documentKind === "terms"
              ? entry.acceptanceKind === "terms"
              : entry.acceptanceKind === "privacy_acknowledgement")),
      ) &&
      new Set(page.entries.map((entry) => entry.id)).size === page.entries.length &&
      (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
  );
/** One bounded own history page, not an export-completion or access grant. */
export type CustomerHistory = z.infer<typeof customerHistoryReply>;
/** Owned bounded thread; redactedAt denotes marker-only resolved support text, not account deletion. No private actor/contact evidence. */
export const customerThreadReply = z
  .strictObject({
    state: z.literal("thread"),
    id: key,
    version: version.max(999999999999999),
    status: report.shape.status,
    category: z.enum(["account", "service", "billing", "privacy", "other"]),
    message,
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    redactedAt: z.string().datetime({ offset: true }).max(64).nullable(),
    entries: z
      .array(
        z.strictObject({
          id: key,
          kind: z.enum(["reply", "customer_reply", "status", "assign"]),
          text: z.string().min(1).max(4000).refine(controls).nullable(),
          version: version.max(999999999999999),
          status: report.shape.status,
          createdAt: z.string().datetime({ offset: true }),
        }),
      )
      .max(30),
    next: key.nullable(),
  })
  .refine(
    (page) =>
      (page.redactedAt === null ||
        (Number.isFinite(Date.parse(page.redactedAt)) &&
          page.redactedAt === page.updatedAt &&
          page.status === "resolved" &&
          page.message === "[Support text redacted after reviewed retention.]" &&
          page.entries.every((row) => row.text === null || row.text === page.message))) &&
      Number.isFinite(Date.parse(page.createdAt)) &&
      Number.isFinite(Date.parse(page.updatedAt)) &&
      Date.parse(page.updatedAt) >= Date.parse(page.createdAt) &&
      new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
      page.entries.every(
        (row, index) =>
          Number.isFinite(Date.parse(row.createdAt)) &&
          row.version <= page.version &&
          (index === 0 || row.version < page.entries[index - 1].version) &&
          ["reply", "customer_reply"].includes(row.kind) === (row.text !== null),
      ) &&
      (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
  );
export const customerReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("account"),
    customer: customer.nullable(),
    policy: policy.nullable(),
    consents: z.array(consent).max(4),
    reports: z.array(report).max(30),
    rights: z.array(rights).max(30),
  }),
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum([
      "onboard",
      "profile",
      "accept_terms",
      "consent",
      "support",
      "rights",
      "revoke_all",
    ]),
  }),
  customerHistoryReply,
  customerThreadReply,
  customerRightsDeliveryReply,
]);
export type CustomerReply = z.infer<typeof customerReply>;

// Transport outcomes are deliberately separate: SQL may return only the success contract.
export const customerWireReply = z.union([
  customerReply,
  z.strictObject({
    state: z.literal("denied"),
    reason: z.enum(["conflict", "session", "budget", "validation", "unavailable"]),
  }),
  z.strictObject({
    state: z.literal("unknown"),
    operation: z.enum([
      "onboard",
      "profile",
      "accept_terms",
      "consent",
      "support",
      "rights",
      "revoke_all",
    ]),
  }),
]);
export type CustomerWireReply = z.infer<typeof customerWireReply>;
