import { z } from "zod";
import { legalBlock } from "./legal-contract";

const id = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const policyVersion = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);

/** Converts validated notice blocks to the same plain text used by native policy storage.
 * @param blocks Bounded heading/paragraph/list blocks; list items have a plain '- ' prefix.
 * @returns Plain text joined by blank lines; empty input returns empty text, never HTML.
 * @example policyNotice([{ type: "paragraph", text: "Review the applicable notice." }])
 */
export function policyNotice(blocks: z.infer<typeof legalBlock>[]): string {
  return blocks
    .map((block) =>
      block.type === "list" ? block.items.map((item) => `- ${item}`).join("\n") : block.text,
    )
    .join("\n\n");
}

/** Customer-onboarding policy only; individual eligibility, acceptance and optional consent are excluded. */
export const policyFields = z
  .strictObject({
    policyVersion,
    noticeBlocks: z.array(legalBlock).min(1).max(40),
    consentNoticeVersion: policyVersion,
    termsId: id,
    privacyId: id,
    eligibilityMode: z.literal("reviewed_adult_self"),
    replacesPolicyVersion: z.string().min(1).max(80).nullable(),
    reviewReference: z.string().trim().min(1).max(200),
  })
  .refine(
    (fields) =>
      fields.termsId !== fields.privacyId &&
      new TextEncoder().encode(policyNotice(fields.noticeBlocks)).byteLength <= 8000 &&
      new TextEncoder().encode(JSON.stringify(fields)).byteLength <= 10000,
    "Notice must fit 8,000 encoded bytes, fields 10,000 bytes, and document IDs must be distinct.",
  );
export const policyCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    id,
    version: z.number().int().min(0).max(2147483644),
    fields: policyFields,
  }),
  z.strictObject({
    kind: z.enum(["approve", "publish"]),
    id,
    version: z.number().int().min(1).max(2147483644),
  }),
]);
export type PolicyCommand = z.infer<typeof policyCommand>;
export const policyRecord = z.strictObject({
  id,
  version: z.number().int().min(1).max(2147483645),
  state: z.enum(["draft", "approved", "published"]),
  fields: policyFields,
  publishedPolicyVersion: z.string().min(1).max(80).nullable(),
  currentPolicy: z.boolean(),
  applicable: z.boolean(),
});
export const policyReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("listed"),
    records: z.array(policyRecord).max(50),
    currentPolicy: z
      .strictObject({ version: z.string().min(1).max(80), termsId: id, privacyId: id })
      .nullable(),
    currentDocuments: z
      .array(
        z.strictObject({
          id,
          kind: z.enum(["terms", "privacy"]),
          version: z.string().min(1).max(80),
          title: z.string().min(1).max(200),
        }),
      )
      .max(2),
  }),
  z.strictObject({ state: z.literal("committed"), record: policyRecord }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
