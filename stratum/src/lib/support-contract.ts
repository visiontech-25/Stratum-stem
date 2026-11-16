import { z } from "zod";
const key = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const version = z.number().int().min(1).max(999999999999999);
const stamp = z
  .string()
  .datetime({ offset: true })
  .max(64)
  .refine((value) => Number.isFinite(Date.parse(value)));
const text = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
/** Fixed support status vocabulary; it is not export/deletion fulfillment evidence. */
export const supportStatus = z.enum(["open", "in_progress", "resolved"]);
/** Fixed queue or exact report thread read; UUID cursors select pagination, never customer identity. */
export const supportReadCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("queue"), status: supportStatus, after: key.nullable() }),
  z.strictObject({ kind: z.literal("thread"), id: key, after: key.nullable() }),
]);
/** Exact versioned staff handling; replies publish in the owned account, never send mail or fulfill rights. */
export const supportChangeCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("status"),
    id: key,
    version: version.max(999999999999998),
    status: supportStatus,
  }),
  z.strictObject({
    kind: z.literal("assign"),
    id: key,
    version: version.max(999999999999998),
    assignedTo: key.nullable(),
  }),
  z.strictObject({
    kind: z.literal("reply"),
    id: key,
    version: version.max(999999999999998),
    text,
  }),
]);
const summary = z
  .strictObject({
    id: key,
    version,
    status: supportStatus,
    category: z.enum(["account", "service", "billing", "privacy", "other"]),
    assignedTo: key.nullable(),
    createdAt: stamp,
    updatedAt: stamp,
  })
  .refine((row) => Date.parse(row.updatedAt) >= Date.parse(row.createdAt));
const entry = z
  .strictObject({
    id: key,
    kind: z.enum(["reply", "customer_reply", "status", "assign"]),
    text: text.nullable(),
    version,
    status: supportStatus,
    createdAt: stamp,
  })
  .refine((row) => ["reply", "customer_reply"].includes(row.kind) === (row.text !== null));
/** Bounded private thread; redactedAt requires marker-only text/resolved immutable state, never whole-account deletion proof. */
export const supportThread = summary
  .safeExtend({
    state: z.literal("thread"),
    message: z.string().min(10).max(4000),
    redactedAt: stamp.nullable(),
    entries: z.array(entry).max(30),
    next: key.nullable(),
  })
  .refine(
    (page) =>
      (page.redactedAt === null ||
        (page.status === "resolved" &&
          page.redactedAt === page.updatedAt &&
          page.message === "[Support text redacted after reviewed retention.]" &&
          page.entries.every((row) => row.text === null || row.text === page.message))) &&
      new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
      page.entries.every(
        (row, index) =>
          row.version <= page.version &&
          (index === 0 || row.version < page.entries[index - 1].version),
      ) &&
      (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
  );
export const supportReply = z.discriminatedUnion("state", [
  z
    .strictObject({
      state: z.literal("queue"),
      status: supportStatus,
      entries: z.array(summary).max(30),
      next: key.nullable(),
    })
    .refine(
      (page) =>
        page.entries.every((row) => row.status === page.status) &&
        new Set(page.entries.map((row) => row.id)).size === page.entries.length &&
        (page.next === null || (page.entries.length === 30 && page.next === page.entries[29].id)),
    ),
  supportThread,
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum(["status", "assign", "reply"]),
    record: summary,
    event: entry,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Strict staff read command accepted by the isolated support capability. */
export type SupportReadCommand = z.infer<typeof supportReadCommand>;
/** One exact staff mutation; current admission and fresh own TOTP remain independent requirements. */
export type SupportChangeCommand = z.infer<typeof supportChangeCommand>;
/** Private display-only thread returned by a currently authorized native read. */
export type SupportThread = z.infer<typeof supportThread>;
