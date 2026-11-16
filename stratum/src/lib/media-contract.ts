import { z } from "zod";
import { videoProvider } from "./media-link-contract";

/** Fixed image/provider portal; historical content never changes its record's portal. */
export const mediaPortal = z.enum(["images", ...videoProvider.options]);
/** One allowlisted image/provider portal, not a caller-selected provider destination. */
export type MediaPortal = z.infer<typeof mediaPortal>;
/** Exact published feed placement; current permissions also apply to historical destinations. */
export const mediaDestination = z.enum([
  "home.showcase",
  "studio.media",
  "academy.media",
  "portfolio.media",
]);
/** Bounded plain media fields and genuine private review pointer; URL validity requires independent native review. */
export const mediaRecordInput = z
  .strictObject({
    destination: mediaDestination,
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(1000),
    alt: z.string().trim().max(300),
    url: z.string().min(1).max(2048),
    position: z.number().int().min(0).max(999),
    reviewReference: z.string().trim().min(1).max(200),
  })
  .refine(
    (record) => new TextEncoder().encode(JSON.stringify(record)).byteLength <= 5500,
    "Media fields exceed encoded bound.",
  );
const id = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const version = z.number().int().min(1).max(2147483646);
/** Exact own-TOTP command; revert selects native retained content, never caller restoration data. */
export const mediaCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    portal: mediaPortal,
    id,
    version: z.number().int().min(0).max(2147483645),
    record: mediaRecordInput,
  }),
  z.strictObject({
    kind: z.enum(["approve", "publish", "withdraw"]),
    portal: mediaPortal,
    id,
    version: version.max(2147483645),
  }),
  z
    .strictObject({
      kind: z.literal("revert"),
      portal: mediaPortal,
      id,
      version: version.min(2).max(2147483645),
      sourceVersion: version.max(2147483644),
      reviewReference: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
    })
    .refine((command) => command.sourceVersion < command.version),
]);
/** Fixed versioned media mutation, independently authorized under native locks. */
export type MediaCommand = z.infer<typeof mediaCommand>;
/** Current private record and independent public identity. Publication metadata identifies the retained
 * snapshot, which can differ from this draft's version/destination; it grants no content rights.
 */
export const mediaRecord = z
  .strictObject({
    id,
    publicId: z
      .string()
      .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
    portal: mediaPortal,
    version,
    state: z.enum(["draft", "approved", "published", "withdrawn"]),
    record: mediaRecordInput,
    published: z.boolean(),
    publication: z.strictObject({ version, destination: mediaDestination }).nullable(),
  })
  .refine(
    (value) =>
      value.publicId !== value.id &&
      value.published === (value.publication !== null) &&
      (value.publication === null || value.publication.version <= value.version),
  );
/** Fixed current feed, bounded history or internal exact-source read. */
export const mediaReadCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("list"), portal: mediaPortal, destination: mediaDestination }),
  z.strictObject({
    kind: z.literal("history"),
    portal: mediaPortal,
    destination: mediaDestination,
    id,
    beforeVersion: version.nullable(),
  }),
  z.strictObject({
    kind: z.literal("version"),
    portal: mediaPortal,
    destination: mediaDestination,
    id,
    version,
  }),
]);
/** Native same-record scoped read; no public draft authority. */
export type MediaReadCommand = z.infer<typeof mediaReadCommand>;
/** Immutable media content version; historical approval/publication confers no current authority. */
export const mediaHistoryEntry = z.strictObject({
  version,
  state: mediaRecord.shape.state,
  record: mediaRecordInput,
  recordedAt: z
    .string()
    .max(64)
    .datetime({ offset: true })
    .refine((value) => Number.isFinite(Date.parse(value))),
});
/** Purpose-specific bounded read or acknowledged mutation receipt; unknown never authorizes repetition. */
export const mediaReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("listed"), records: z.array(mediaRecord).max(100) }),
  z.strictObject({ state: z.literal("committed"), record: mediaRecord }),
  z
    .strictObject({
      state: z.literal("history"),
      record: mediaRecord,
      entries: z.array(mediaHistoryEntry).max(10),
      nextVersion: version.nullable(),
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
    .strictObject({ state: z.literal("version"), record: mediaRecord, entry: mediaHistoryEntry })
    .refine((reply) => reply.entry.version <= reply.record.version),
  z
    .strictObject({
      state: z.literal("reverted"),
      operation: z.literal("revert"),
      sourceVersion: version.max(2147483644),
      record: mediaRecord,
    })
    .refine(
      (reply) => reply.record.state === "draft" && reply.sourceVersion < reply.record.version - 1,
    ),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
