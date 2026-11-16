import { z } from "zod";

const id = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** Exact current staff-document acceptance only; it never creates admission, membership or optional consent. */
export const staffPolicyCommand = z.strictObject({
  kind: z.literal("accept"),
  termsId: id,
  termsDigest: digest,
  privacyId: id,
  privacyDigest: digest,
  termsAccepted: z.literal(true),
  privacyAcknowledged: z.literal(true),
});
/** Exact explicit own-policy command type; inferred only from the strict current-document schema. */
export type StaffPolicyCommand = z.infer<typeof staffPolicyCommand>;
/** Current private staff document plus this actor's native acknowledgement flag; no review references or other identities. */
export const staffPolicyDocument = z.strictObject({
  id,
  kind: z.enum(["terms", "privacy"]),
  version: z.string().min(1).max(80),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(100000),
  digest,
  effectiveAt: z
    .string()
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value))),
  accepted: z.boolean(),
});
/** Purpose-specific own-policy evidence; exactly one current terms and privacy document or exact acknowledged IDs. */
export const staffPolicyReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("documents"),
    documents: z
      .array(staffPolicyDocument)
      .length(2)
      .refine(
        (documents) =>
          new Set(documents.map((document) => document.kind)).size === 2 &&
          new Set(documents.map((document) => document.id)).size === 2,
      ),
  }),
  z.strictObject({ state: z.literal("accepted"), termsId: id, privacyId: id }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
