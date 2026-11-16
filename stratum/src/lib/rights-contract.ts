import { z } from "zod";
import {
  rightsPageScope,
  reviewedRightsPage,
  rightsAccountRelease,
} from "../server/backend/contracts/rights-page";
const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const version = z.number().int().min(1).max(999999999999999);
const stamp = z
  .string()
  .max(64)
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const reference = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const notice = z
  .string()
  .trim()
  .min(10)
  .max(2000)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const company = z
  .string()
  .trim()
  .max(160)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))
  .nullable();
const profile = z
  .strictObject({
    version,
    accountType: z.enum(["parent", "student", "client"]),
    fullName: name,
    companyName: company,
  })
  .refine((row) => row.companyName === null || row.accountType === "client");
const correction = z.strictObject({
  id,
  requestVersion: version.min(2),
  profileVersion: version.min(2),
  profileDigest: z.string().regex(/^[a-f0-9]{64}$/),
  reviewReference: reference,
  decisionNotice: notice,
  createdAt: stamp,
});
/** Retained request status; completion requires an actual atomic reviewed correction, never a status command. */
export const rightsStatus = z.enum(["received", "reviewing", "completed", "declined"]);
/** Fixed purpose-filtered local page scope; contacts and customer-safe payments require the same genuine review, never private staff/Auth or provider authority. */
export const rightsDataScope = rightsPageScope;
/** Fixed queue/native cursor, digest-only history or exact same-customer support metadata; never customer identity selection. */
export const rightsReadCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("queue"), status: rightsStatus, after: id.nullable() }),
  z.strictObject({ kind: z.literal("record"), id, after: id.nullable() }),
  z.strictObject({ kind: z.literal("disclosures"), id, after: id.nullable() }),
  z.strictObject({ kind: z.literal("retention_history"), id, after: id.nullable() }),
  z.strictObject({ kind: z.literal("redaction_target"), id, reportId: id }),
  z.strictObject({ kind: z.literal("redactions"), id, after: id.nullable() }),
]);
/** Versioned triage/correction/page/lawful account-release/retention/redaction commands; no status-only completion or caller-selected recipient. */
export const rightsChangeCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("assign"),
    id,
    version: version.max(999999999999998),
    assignedTo: id.nullable(),
  }),
  z.strictObject({
    kind: z.literal("review"),
    id,
    version: version.max(999999999999998),
    reviewReference: reference,
    dueAt: stamp.transform((value) => new Date(value).toISOString()),
  }),
  z.strictObject({
    kind: z.literal("decline"),
    id,
    version: version.max(999999999999998),
    reviewReference: reference,
    notice,
  }),
  z.strictObject({
    kind: z.literal("correct"),
    id,
    version: version.max(999999999999998),
    profileVersion: version.max(999999999999998),
    reviewReference: reference,
    notice,
    fullName: name,
    companyName: company,
  }),
  z
    .strictObject({
      kind: z.literal("export_page"),
      id,
      version,
      scope: rightsDataScope,
      after: id.nullable(),
      reviewReference: reference,
    })
    .refine(
      (command) =>
        !["profile", "contacts", "service_closure"].includes(command.scope) ||
        command.after === null,
    ),
  z
    .strictObject({
      kind: z.literal("release_page"),
      id,
      version,
      disclosureId: id,
      pageDigest: z.string().regex(/^[a-f0-9]{64}$/),
      reviewReference: reference,
      lawfulBasisReference: reference,
      notice,
    })
    .refine((command) => command.reviewReference !== command.lawfulBasisReference),
  z.strictObject({
    kind: z.literal("retention"),
    id,
    version,
    policyVersion: z.number().int().min(0).max(999999999999998),
    reviewReference: reference,
    dueAt: stamp.transform((value) => new Date(value).toISOString()),
  }),
  z.strictObject({
    kind: z.literal("hold"),
    id,
    version,
    policyVersion: z.number().int().min(0).max(999999999999998),
    reviewReference: reference,
    held: z.boolean(),
  }),
  z
    .strictObject({
      kind: z.literal("redact_support"),
      id,
      version,
      policyVersion: version,
      reportId: id,
      reportVersion: version.max(999999999999998),
      reviewReference: reference,
      lawfulBasisReference: reference,
    })
    .refine((command) => command.reviewReference !== command.lawfulBasisReference),
]);
const summary = z
  .strictObject({
    id,
    version,
    requestType: z.enum(["access", "correction", "export", "delete"]),
    status: rightsStatus,
    assignedTo: id.nullable(),
    createdAt: stamp,
    updatedAt: stamp,
  })
  .refine((row) => Date.parse(row.updatedAt) >= Date.parse(row.createdAt));
const event = z
  .strictObject({
    id,
    kind: z.enum(["assign", "review", "decline"]),
    version: version.min(2),
    status: z.enum(["received", "reviewing", "declined"]),
    assignedTo: id.nullable(),
    reviewReference: reference.nullable(),
    reviewDueAt: stamp.nullable(),
    decisionNotice: notice.nullable(),
    createdAt: stamp,
  })
  .refine(
    (row) =>
      row.kind === "assign" ||
      (row.reviewReference !== null &&
        (row.kind === "review"
          ? row.status === "reviewing" &&
            row.reviewDueAt !== null &&
            Date.parse(row.reviewDueAt) > Date.parse(row.createdAt) &&
            row.decisionNotice === null
          : row.status === "declined" && row.decisionNotice !== null)),
  );
/** Latest append-only reviewed deletion policy, not permission to delete or a statutory schedule. Holds survive retention changes. */
export const rightsPrivacyPolicy = z
  .strictObject({
    id,
    requestVersion: version,
    version,
    kind: z.enum(["retention", "hold"]),
    reviewReference: reference,
    retentionDueAt: stamp.nullable(),
    retentionReference: reference.nullable(),
    legalHold: z.boolean(),
    holdReference: reference.nullable(),
    createdAt: stamp,
  })
  .refine(
    (row) =>
      (row.retentionDueAt === null) === (row.retentionReference === null) &&
      (!row.legalHold || row.holdReference !== null) &&
      (row.kind !== "retention" ||
        (row.retentionDueAt !== null && row.retentionReference === row.reviewReference)) &&
      (row.kind !== "hold" || row.holdReference === row.reviewReference),
  );
/** Private request and bounded review/correction evidence; profile is disclosed only for a reviewing correction, without email/Auth identity. */
export const rightsRecord = summary
  .safeExtend({
    state: z.literal("record"),
    message: z.string().min(10).max(4000),
    correctionProfile: profile.nullable(),
    correction: correction.nullable(),
    privacyPolicy: rightsPrivacyPolicy.nullable(),
    reviewReference: reference.nullable(),
    reviewDueAt: stamp.nullable(),
    decisionNotice: notice.nullable(),
    entries: z.array(event).max(30),
    next: id.nullable(),
  })
  .refine(
    (page) =>
      (page.privacyPolicy === null ||
        (page.requestType === "delete" &&
          page.privacyPolicy.requestVersion <= page.version &&
          Date.parse(page.privacyPolicy.createdAt) >= Date.parse(page.createdAt))) &&
      (page.correctionProfile === null ||
        (page.requestType === "correction" && page.status === "reviewing")) &&
      (page.correction === null ||
        (page.requestType === "correction" &&
          page.status === "completed" &&
          page.correction.requestVersion === page.version &&
          page.correction.reviewReference === page.reviewReference &&
          page.correction.decisionNotice === page.decisionNotice &&
          page.correction.createdAt === page.updatedAt)) &&
      new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
      page.entries.every(
        (row, index) =>
          row.version <= page.version &&
          (index === 0 || row.version < page.entries[index - 1].version),
      ) &&
      (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
  );
/** One retained digest-only access-page receipt; does not assert delivery, completeness or request fulfillment. */
export const rightsDisclosure = z
  .strictObject({
    id,
    requestVersion: version,
    scope: rightsDataScope,
    after: id.nullable(),
    next: id.nullable(),
    rowCount: z.number().int().min(0).max(30),
    pageDigest: z.string().regex(/^[a-f0-9]{64}$/),
    reviewReference: reference,
    createdAt: stamp,
  })
  .refine(
    (row) =>
      (row.next === null || row.rowCount === 30) &&
      ((row.scope !== "profile" && row.scope !== "contacts") ||
        (row.after === null && row.next === null && row.rowCount === 1)),
  );
/** Exact retained native page for private review or separately authorized account-only release. */
export const rightsDataPage = reviewedRightsPage;
/** Minimal same-customer support target metadata; no original text/assignment. replyCount caps at 201 (over-bound sentinel). */
export const rightsSupportTarget = z
  .strictObject({
    id,
    version,
    status: z.enum(["open", "in_progress", "resolved"]),
    category: z.enum(["account", "service", "billing", "privacy", "other"]),
    createdAt: stamp,
    updatedAt: stamp,
    redactedAt: stamp.nullable(),
    replyCount: z.number().int().min(0).max(201),
  })
  .refine(
    (row) =>
      Date.parse(row.updatedAt) >= Date.parse(row.createdAt) &&
      (row.redactedAt === null || (row.status === "resolved" && row.redactedAt === row.updatedAt)),
  );
/** Immutable digest-only evidence for one atomic resolved non-billing report redaction, never whole-account fulfillment. */
export const rightsSupportRedaction = z
  .strictObject({
    id,
    requestVersion: version,
    policyVersion: version,
    reportId: id,
    previousVersion: version.max(999999999999998),
    version: version.min(2),
    messageDigest: z.string().regex(/^[a-f0-9]{64}$/),
    repliesDigest: z.string().regex(/^[a-f0-9]{64}$/),
    replyCount: z.number().int().min(0).max(200),
    reviewReference: reference,
    lawfulBasisReference: reference,
    createdAt: stamp,
  })
  .refine(
    (row) =>
      row.version === row.previousVersion + 1 && row.reviewReference !== row.lawfulBasisReference,
  );
/** Strict purpose-specific transport result; local data review or support redaction is not whole-account rights fulfillment. */
export const rightsReply = z.discriminatedUnion("state", [
  z
    .strictObject({
      state: z.literal("queue"),
      status: rightsStatus,
      entries: z.array(summary).max(30),
      next: id.nullable(),
    })
    .refine(
      (page) =>
        page.entries.every((row) => row.status === page.status) &&
        new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
        (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
    ),
  rightsRecord,
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum(["assign", "review", "decline"]),
    record: summary,
    event,
  }),
  z
    .strictObject({
      state: z.literal("corrected"),
      operation: z.literal("correct"),
      record: summary,
      profile,
      correction,
    })
    .refine(
      (reply) =>
        reply.record.requestType === "correction" &&
        reply.record.status === "completed" &&
        reply.record.version === reply.correction.requestVersion &&
        reply.profile.version === reply.correction.profileVersion &&
        reply.record.updatedAt === reply.correction.createdAt,
    ),
  z
    .strictObject({
      state: z.literal("disclosures"),
      id,
      version,
      entries: z.array(rightsDisclosure).max(30),
      next: id.nullable(),
    })
    .refine(
      (page) =>
        new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
        page.entries.every(
          (row, index) =>
            row.requestVersion <= page.version &&
            (index === 0 ||
              Date.parse(page.entries[index - 1].createdAt) >= Date.parse(row.createdAt)),
        ) &&
        (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
    ),
  z
    .strictObject({
      state: z.literal("exported"),
      operation: z.literal("export_page"),
      record: summary,
      page: rightsDataPage,
      disclosure: rightsDisclosure,
    })
    .refine(
      (reply) =>
        ["access", "export"].includes(reply.record.requestType) &&
        reply.record.status === "reviewing" &&
        reply.record.version === reply.disclosure.requestVersion &&
        reply.page.scope === reply.disclosure.scope &&
        reply.page.entries.length === reply.disclosure.rowCount &&
        reply.page.next === reply.disclosure.next &&
        Date.parse(reply.disclosure.createdAt) >= Date.parse(reply.record.updatedAt) &&
        reply.page.entries.every(
          (row) =>
            (row.kind !== "profile" && row.kind !== "contacts") || row.id === reply.record.id,
        ) &&
        !reply.page.entries.some((row) => row.id === reply.disclosure.after),
    ),
  z
    .strictObject({
      state: z.literal("released"),
      operation: z.literal("release_page"),
      record: summary,
      page: rightsDataPage,
      disclosure: rightsDisclosure,
      release: rightsAccountRelease,
    })
    .refine(
      (reply) =>
        ["access", "export"].includes(reply.record.requestType) &&
        reply.record.status === "reviewing" &&
        reply.record.version === reply.disclosure.requestVersion &&
        reply.record.version === reply.release.requestVersion &&
        reply.release.disclosureId === reply.disclosure.id &&
        reply.release.pageDigest === reply.disclosure.pageDigest &&
        Date.parse(reply.release.releasedAt) >= Date.parse(reply.disclosure.createdAt) &&
        reply.page.scope === reply.disclosure.scope &&
        reply.page.entries.length === reply.disclosure.rowCount &&
        reply.page.entries.every(
          (row) =>
            (row.kind !== "profile" && row.kind !== "contacts") || row.id === reply.record.id,
        ) &&
        reply.page.next === reply.disclosure.next &&
        !reply.page.entries.some((row) => row.id === reply.disclosure.after),
    ),
  z
    .strictObject({
      state: z.literal("retention_history"),
      id,
      version,
      entries: z.array(rightsPrivacyPolicy).max(30),
      next: id.nullable(),
    })
    .refine(
      (page) =>
        new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
        page.entries.every(
          (row, index) =>
            row.requestVersion <= page.version &&
            (index === 0 || row.version < page.entries[index - 1].version),
        ) &&
        (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
    ),
  z
    .strictObject({
      state: z.literal("retention_saved"),
      operation: z.enum(["retention", "hold"]),
      record: summary,
      policy: rightsPrivacyPolicy,
    })
    .refine(
      (reply) =>
        reply.record.requestType === "delete" &&
        reply.record.status === "reviewing" &&
        reply.record.version === reply.policy.requestVersion &&
        reply.operation === reply.policy.kind &&
        Date.parse(reply.policy.createdAt) >= Date.parse(reply.record.updatedAt) &&
        (reply.policy.retentionDueAt === null ||
          Date.parse(reply.policy.retentionDueAt) >= Date.parse(reply.record.createdAt)),
    ),
  z
    .strictObject({
      state: z.literal("redaction_target"),
      record: rightsRecord,
      report: rightsSupportTarget,
    })
    .refine((reply) => reply.record.requestType === "delete"),
  z
    .strictObject({
      state: z.literal("redactions"),
      id,
      version,
      entries: z.array(rightsSupportRedaction).max(30),
      next: id.nullable(),
    })
    .refine(
      (page) =>
        new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
        page.entries.every(
          (row, index) =>
            row.requestVersion <= page.version &&
            (index === 0 ||
              Date.parse(page.entries[index - 1].createdAt) >= Date.parse(row.createdAt)),
        ) &&
        (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
    ),
  z
    .strictObject({
      state: z.literal("support_redacted"),
      operation: z.literal("redact_support"),
      record: summary,
      report: rightsSupportTarget,
      redaction: rightsSupportRedaction,
    })
    .refine(
      (reply) =>
        reply.record.requestType === "delete" &&
        reply.record.status === "reviewing" &&
        reply.record.version === reply.redaction.requestVersion &&
        reply.report.id === reply.redaction.reportId &&
        reply.report.version === reply.redaction.version &&
        reply.report.category !== "billing" &&
        reply.report.status === "resolved" &&
        reply.report.redactedAt === reply.redaction.createdAt &&
        reply.report.replyCount === reply.redaction.replyCount &&
        Date.parse(reply.redaction.createdAt) >= Date.parse(reply.record.updatedAt),
    ),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Exact read accepted by the isolated native triage capability. */
export type RightsReadCommand = z.infer<typeof rightsReadCommand>;
/** One versioned genuine-review command bound to fresh own TOTP. */
export type RightsChangeCommand = z.infer<typeof rightsChangeCommand>;
/** Expiring browser presentation only, never native authority. */
export type RightsRecord = z.infer<typeof rightsRecord>;
