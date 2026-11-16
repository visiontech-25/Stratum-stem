import { z } from "zod";

const id = z.string().uuid();
const version = z.number().int().min(1).max(2147483644);
const plain = (maximum: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
export const inquirySubmission = z.strictObject({
  submissionKey: id,
  source: z.enum(["contact", "home"]),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .refine((value) => /^[\x21-\x7e]+$/.test(value)),
  name: z
    .string()
    .trim()
    .max(100)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
  interest: z.enum(["general", "studio", "academy"]),
  message: plain(4000),
});
export type InquirySubmission = z.infer<typeof inquirySubmission>;
export const inquiryReceipt = z.strictObject({ state: z.literal("received"), receipt: id });
export const inquiryStatus = z.enum(["new", "in_progress", "handled"]);
export const inquiryDeliveryState = z.enum([
  "queued",
  "blocked_verification",
  "attempted_unknown",
  "provider_accepted",
  "provider_delivered",
  "failed",
  "bounced",
  "complained",
  "cancelled",
]);
export const inquiryDeliveryEvidence = z.strictObject({
  messageId: id,
  attemptId: id,
  providerId: id,
  eventId: z.string().regex(/^[A-Za-z0-9_:/-]{1,200}$/),
  kind: z.enum(["provider_accepted", "provider_delivered", "failed", "bounced", "complained"]),
  occurredAt: z.string().datetime({ offset: true }),
});
export const inquiryEvidenceReply = z.strictObject({
  state: z.literal("evidence_recorded"),
  id,
  delivery: inquiryDeliveryState,
});
export type InquiryDeliveryEvidence = z.infer<typeof inquiryDeliveryEvidence>;
export const inquiryReadCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("list"),
    cursor: id.nullable(),
    status: inquiryStatus.nullable(),
  }),
  z.strictObject({ kind: z.literal("detail"), id }),
  z.strictObject({ kind: z.literal("messages"), id, cursor: id.nullable() }),
  z.strictObject({ kind: z.literal("notices") }),
]);
export const inquiryChangeCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("status"), id, version, status: inquiryStatus }),
  z.strictObject({ kind: z.literal("reply"), id, version, text: plain(4000) }),
  z.strictObject({ kind: z.literal("request_verification"), id, version }),
  z.strictObject({ kind: z.literal("send"), id, version, messageId: id }),
  z.strictObject({ kind: z.literal("cancel_message"), id, version, messageId: id }),
  z.strictObject({
    kind: z.literal("retention"),
    id,
    version,
    dueAt: z.string().max(64).datetime({ offset: true }),
    reviewReference: plain(200),
  }),
  z.strictObject({
    kind: z.literal("hold"),
    id,
    version,
    held: z.boolean(),
    reviewReference: plain(200),
  }),
  z.strictObject({ kind: z.literal("anonymize"), id, version, reviewReference: plain(200) }),
  z.strictObject({ kind: z.literal("export"), id, version, cursor: id.nullable() }),
]);
export type InquiryReadCommand = z.infer<typeof inquiryReadCommand>;
export type InquiryChangeCommand = z.infer<typeof inquiryChangeCommand>;
const timestamp = z
  .string()
  .max(64)
  .refine((value) => Number.isFinite(Date.parse(value)));
export const inquirySummary = z.strictObject({
  id,
  version: z.number().int().min(1).max(2147483645),
  status: inquiryStatus,
  createdAt: timestamp,
  source: z.enum(["contact", "home"]),
  interest: z.enum(["general", "studio", "academy"]),
  contactVerified: z.boolean(),
});
export const inquiryMessage = z.strictObject({
  id,
  kind: z.enum(["reply", "verification"]),
  text: z.string().max(4000),
  delivery: inquiryDeliveryState,
  sendAuthorized: z.boolean(),
  createdAt: timestamp,
});
export const inquiryDetail = inquirySummary.extend({
  email: z.string().email().max(254),
  name: z.string().max(100),
  message: z.string().max(4000),
  messages: z.array(inquiryMessage).max(50),
  moreMessages: z.boolean(),
  retentionDueAt: timestamp.nullable(),
  retentionReviewReference: z.string().max(200).nullable(),
  legalHold: z.boolean(),
  holdReviewReference: z.string().max(200).nullable(),
  anonymizedAt: timestamp.nullable(),
});
export const inquiryExportPage = z.strictObject({
  inquiryId: id,
  messages: z.array(inquiryMessage).max(50),
  nextCursor: id.nullable(),
});
export const systemNotice = z.strictObject({
  type: z.enum(["inquiry_attention", "inquiry_delivery_attention", "inquiry_retention_attention"]),
  inquiryId: id,
});
export const inquiryReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("listed"),
    records: z.array(inquirySummary).max(25),
    nextCursor: id.nullable(),
  }),
  z.strictObject({ state: z.literal("detail"), record: inquiryDetail }),
  z.strictObject({
    state: z.literal("messages"),
    inquiryId: id,
    messages: z.array(inquiryMessage).max(50),
    nextCursor: id.nullable(),
  }),
  z.strictObject({
    state: z.literal("notices"),
    notices: z.array(systemNotice).max(25),
    moreAvailable: z.boolean(),
  }),
  z.strictObject({
    state: z.literal("committed"),
    record: inquiryDetail,
    messageId: id.nullable(),
    export: inquiryExportPage.optional(),
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
