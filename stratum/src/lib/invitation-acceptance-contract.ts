import { z } from "zod";
import { memberSection } from "./member-contract";
import { staffPolicyDocument } from "./staff-policy-contract";
const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const version = z.number().int().min(1).max(999_999_999_999_999);
const sections = z
  .array(memberSection)
  .max(9)
  .refine((items) => new Set(items).size === items.length);
/** Exact intended recipient acknowledgement. Token digest is server derived, never email/metadata authority. */
export const invitationAcceptanceCommand = z.strictObject({
  kind: z.literal("accept"),
  id,
  version: version.max(999_999_999_999_998),
  tokenDigest: digest,
  termsId: id,
  termsDigest: digest,
  privacyId: id,
  privacyDigest: digest,
  termsAccepted: z.literal(true),
  privacyAcknowledged: z.literal(true),
});
/** Browser acknowledgement excludes the token digest; the HTTP boundary derives it from the exact staged bearer. */
export const invitationAcceptanceSubmission = invitationAcceptanceCommand.omit({
  tokenDigest: true,
});
/** Exact acceptance proof contract; identity, role and sections are never selected by the recipient. */
export type InvitationAcceptanceCommand = z.infer<typeof invitationAcceptanceCommand>;
/** Explicit bounded own invitation review and acknowledged atomic membership receipt; no other invitees or contact projection. */
export const invitationAcceptanceReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("review"),
    id,
    version,
    targetKind: z.enum(["cofounder", "staff"]),
    role: z.enum(["editor", "viewer"]),
    sections,
    expiresAt: z
      .string()
      .max(64)
      .refine((value) => Number.isFinite(Date.parse(value))),
    aal2: z.boolean(),
    documents: z
      .array(staffPolicyDocument)
      .length(2)
      .refine(
        (items) =>
          new Set(items.map((item) => item.kind)).size === 2 &&
          new Set(items.map((item) => item.id)).size === 2,
      ),
  }),
  z.strictObject({
    state: z.literal("accepted"),
    id,
    version,
    memberId: id,
    targetKind: z.enum(["cofounder", "staff"]),
    role: z.enum(["editor", "viewer"]),
    sections,
    termsId: id,
    privacyId: id,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** The mailed bearer fragment is staged only in memory until an explicit same-origin request. */
export const invitationAcceptanceLink = z.strictObject({
  id,
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
