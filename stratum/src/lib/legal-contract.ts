import { z } from "zod";

export const legalKind = z.enum(["terms", "privacy"]);
export const legalBlock = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.enum(["paragraph", "heading"]),
    text: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    type: z.literal("list"),
    items: z.array(z.string().trim().min(1).max(1000)).min(1).max(20),
  }),
]);
const id = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
/** Bounded plain-text legal blocks only; never caller HTML, acceptance evidence or an age policy. */
export const legalFields = z
  .strictObject({
    kind: legalKind,
    documentVersion: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/),
    title: z.string().trim().min(1).max(200),
    blocks: z.array(legalBlock).min(1).max(100),
    replacesDocumentId: id.nullable(),
    reviewReference: z.string().trim().min(1).max(200),
  })
  .refine(
    (fields) => new TextEncoder().encode(JSON.stringify(fields)).byteLength <= 18000,
    "Legal fields exceed the encoded document limit.",
  );
export const legalCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    id,
    version: z.number().int().min(0).max(2147483644),
    fields: legalFields,
  }),
  z.strictObject({
    kind: z.enum(["approve", "publish"]),
    id,
    version: z.number().int().min(1).max(2147483644),
  }),
]);
export type LegalCommand = z.infer<typeof legalCommand>;
export const legalRecord = z.strictObject({
  id,
  version: z.number().int().min(1).max(2147483645),
  state: z.enum(["draft", "approved", "published"]),
  fields: legalFields,
  documentId: id.nullable(),
  currentDocument: z.boolean(),
});
export const legalReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("listed"),
    records: z.array(legalRecord).max(50),
    currentDocuments: z
      .array(
        z.strictObject({
          id,
          kind: legalKind,
          version: z.string().min(1).max(80),
          title: z.string().min(1).max(200),
        }),
      )
      .max(2),
  }),
  z.strictObject({ state: z.literal("committed"), record: legalRecord }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
