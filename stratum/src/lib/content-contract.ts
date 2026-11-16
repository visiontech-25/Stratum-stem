import { z } from "zod";
import { contentPortal, contentPublicFields } from "./content-public-contract";

const id = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const version = z.number().int().min(1).max(2147483645);
const reference = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
/** Private reviewed fields; only content, never reviewReference, enters a public snapshot projection. */
export const contentFields = z
  .strictObject({ content: contentPublicFields, reviewReference: reference })
  .refine((value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 24000);
/** Current private content record; published refers to a separate retained snapshot, not this draft. */
export const contentRecord = z.strictObject({
  id,
  version,
  fields: contentFields,
  state: z.enum(["draft", "approved", "published", "withdrawn"]),
  published: z.boolean(),
});
/** Portal-bound operations; revert copies earlier content only and requires a new genuine review. */
export const contentCommand = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("save"),
      portal: contentPortal,
      id,
      version: z.number().int().min(0).max(2147483644),
      fields: contentFields,
    })
    .refine((value) => value.portal === value.fields.content.portal),
  z.strictObject({
    kind: z.enum(["approve", "publish", "withdraw"]),
    portal: contentPortal,
    id,
    version: version.max(2147483644),
  }),
  z
    .strictObject({
      kind: z.literal("revert"),
      portal: contentPortal,
      id,
      version: version.max(2147483644),
      sourceVersion: version.max(2147483643),
      reviewReference: reference,
    })
    .refine((value) => value.sourceVersion < value.version),
]);
/** Explicit native cursor reads. Exact retained version is an internal adapter read, not an HTTP action. */
export const contentReadCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list"), portal: contentPortal, afterId: id.nullable() }),
  z.strictObject({ kind: z.literal("record"), portal: contentPortal, id }),
  z.strictObject({
    kind: z.literal("history"),
    portal: contentPortal,
    id,
    beforeVersion: version.nullable(),
  }),
  z.strictObject({ kind: z.literal("version"), portal: contentPortal, id, version }),
]);
/** Immutable earlier fields/state. Historical rights/publication do not authorize reuse or publication. */
export const contentHistoryEntry = z.strictObject({
  version,
  fields: contentFields,
  state: contentRecord.shape.state,
  recordedAt: z
    .string()
    .datetime({ offset: true })
    .refine((value) => Number.isFinite(Date.parse(value))),
});
/** Purpose-bound receipt; cursors use retained native rows, not client timestamp rounding. */
export const contentReply = z.discriminatedUnion("state", [
  z
    .strictObject({
      state: z.literal("listed"),
      portal: contentPortal,
      records: z.array(contentRecord).max(30),
      next: id.nullable(),
    })
    .refine(
      (value) =>
        value.records.every(
          (record, index) =>
            record.fields.content.portal === value.portal &&
            (index === 0 || record.id > value.records[index - 1].id),
        ) &&
        (value.next === null ||
          (value.records.length === 30 && value.next === value.records[29].id)),
    ),
  z.strictObject({ state: z.literal("record"), record: contentRecord.nullable() }),
  z
    .strictObject({
      state: z.literal("history"),
      record: contentRecord,
      entries: z.array(contentHistoryEntry).max(10),
      nextVersion: version.nullable(),
    })
    .refine(
      (value) =>
        value.entries.every(
          (row, index) =>
            row.version <= value.record.version &&
            row.fields.content.portal === value.record.fields.content.portal &&
            (index === 0 || row.version < value.entries[index - 1].version),
        ) &&
        (value.nextVersion === null ||
          (value.entries.length === 10 && value.nextVersion === value.entries[9].version)),
    ),
  z
    .strictObject({
      state: z.literal("version"),
      record: contentRecord,
      entry: contentHistoryEntry,
    })
    .refine((value) => value.entry.version <= value.record.version),
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum(["save", "approve", "publish", "withdraw", "revert"]),
    record: contentRecord,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Exact command bound to fresh own TOTP and independently checked by the native content capability. */
export type ContentCommand = z.infer<typeof contentCommand>;
/** Fixed portal read request; never an arbitrary table, path or query. */
export type ContentReadCommand = z.infer<typeof contentReadCommand>;
/** Private presentation only, cleared on expiry, hiding and dispatch. */
export type ContentRecord = z.infer<typeof contentRecord>;
