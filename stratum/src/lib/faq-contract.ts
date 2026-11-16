import { z } from "zod";

/** Exact public placement for a plain FAQ, independently published to Home or Academy. */
export const faqDestination = z.enum(["home.faq", "academy.faq"]);
const id = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);

/** Plain public FAQ text with an exact destination and private evidence reference; never caller HTML. */
export const faqFields = z
  .strictObject({
    destination: faqDestination,
    question: z.string().trim().min(1).max(300),
    answer: z.string().trim().min(1).max(4000),
    position: z.number().int().min(0).max(999),
    reviewReference: z.string().trim().min(1).max(200),
  })
  .refine(
    (fields) => new TextEncoder().encode(JSON.stringify(fields)).byteLength <= 14000,
    "FAQ fields exceed 14,000 encoded bytes.",
  );
/** Exact versioned content/publication/revert command bound to fresh own TOTP; no raw audit/SQL restoration. */
export const faqCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    id,
    version: z.number().int().min(0).max(2147483644),
    fields: faqFields,
  }),
  z.strictObject({
    kind: z.enum(["approve", "publish", "withdraw"]),
    id,
    version: z.number().int().min(1).max(2147483644),
  }),
  z
    .strictObject({
      kind: z.literal("revert"),
      id,
      version: z.number().int().min(2).max(2147483644),
      sourceVersion: z.number().int().min(1).max(2147483643),
      reviewReference: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
    })
    .refine((command) => command.sourceVersion < command.version),
]);
/** Versioned native FAQ mutation; revert copies only retained content into a new draft. */
export type FaqCommand = z.infer<typeof faqCommand>;
/** Current private FAQ content/state; published indicates a separate retained public snapshot, not this draft. */
export const faqRecord = z.strictObject({
  id,
  version: z.number().int().min(1).max(2147483645),
  state: z.enum(["draft", "approved", "published", "withdrawn"]),
  fields: faqFields,
  published: z.boolean(),
});
/** Fixed catalogue, ten-entry history cursor or internal exact retained version; never public draft access. */
export const faqReadCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list") }),
  z.strictObject({
    kind: z.literal("history"),
    id,
    beforeVersion: z.number().int().min(1).max(2147483645).nullable(),
  }),
  z.strictObject({
    kind: z.literal("version"),
    id,
    version: z.number().int().min(1).max(2147483645),
  }),
]);
/** Exact fixed catalogue/history read with a native same-record version cursor. */
export type FaqReadCommand = z.infer<typeof faqReadCommand>;
/** One immutable bounded content version; historical approval/publication state grants no current authority. */
export const faqHistoryEntry = z.strictObject({
  version: z.number().int().min(1).max(2147483645),
  state: faqRecord.shape.state,
  fields: faqFields,
  recordedAt: z
    .string()
    .max(64)
    .datetime({ offset: true })
    .refine((value) => Number.isFinite(Date.parse(value))),
});
/** Strict purpose-specific FAQ receipt. Revert creates a new draft and preserves public snapshot. */
export const faqReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("listed"), records: z.array(faqRecord).max(100) }),
  z.strictObject({ state: z.literal("committed"), record: faqRecord }),
  z
    .strictObject({
      state: z.literal("history"),
      record: faqRecord,
      entries: z.array(faqHistoryEntry).max(10),
      nextVersion: z.number().int().min(1).max(2147483645).nullable(),
    })
    .refine(
      (page) =>
        page.entries.every(
          (row, index) =>
            row.version <= page.record.version &&
            (index === 0 || row.version < page.entries[index - 1].version),
        ) &&
        (page.nextVersion === null ||
          (page.entries.length === 10 && page.nextVersion === page.entries[9].version)),
    ),
  z
    .strictObject({ state: z.literal("version"), record: faqRecord, entry: faqHistoryEntry })
    .refine((reply) => reply.entry.version <= reply.record.version),
  z
    .strictObject({
      state: z.literal("reverted"),
      operation: z.literal("revert"),
      sourceVersion: z.number().int().min(1).max(2147483643),
      record: faqRecord,
    })
    .refine(
      (reply) => reply.record.state === "draft" && reply.sourceVersion < reply.record.version - 1,
    ),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
