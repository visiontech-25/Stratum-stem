import { z } from "zod";
const id = z.string().uuid();
/** Existing ordinary staff sections only; Later projects/inventory/students are not grants. */
export const memberSection = z.enum([
  "site_content",
  "media",
  "courses",
  "portfolio",
  "faq_testimonials",
  "team_page",
  "inquiries",
  "billing",
  "customers",
]);
const sections = z
  .array(memberSection)
  .max(9)
  .refine((items) => new Set(items).size === items.length);
/** Exact persisted-member version and allowed access fields; no self, classification, owner or profile payload. */
export const memberCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("update"),
    id,
    version: z.number().int().min(1).max(999_999_999_999_998),
    role: z.enum(["editor", "viewer"]),
    sections,
  }),
  z.strictObject({
    kind: z.literal("deactivate"),
    id,
    version: z.number().int().min(1).max(999_999_999_999_998),
  }),
  z.strictObject({
    kind: z.literal("reactivate"),
    id,
    version: z.number().int().min(1).max(999_999_999_999_998),
  }),
]);
/** Private bounded cofounder directory record; manageable is presentation, not authority. */
export const memberRecord = z.strictObject({
  id,
  name: z.string().max(120),
  email: z.string().min(3).max(320),
  kind: z.enum(["cofounder", "staff"]),
  role: z.enum(["superuser", "editor", "viewer"]),
  active: z.boolean(),
  version: z.number().int().min(1).max(999_999_999_999_999),
  sections,
  manageable: z.boolean(),
});
/** Purpose-specific private page/commit receipts, never invitation tokens or MFA codes. */
export const memberReply = z.discriminatedUnion("state", [
  z
    .strictObject({
      state: z.literal("directory"),
      members: z.array(memberRecord).max(50),
      next: id.nullable(),
    })
    .refine(
      (reply) =>
        new Set(reply.members.map((item) => item.id)).size === reply.members.length &&
        (!reply.next || (reply.members.length === 50 && reply.members[49].id === reply.next)),
    ),
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum(["update", "deactivate", "reactivate"]),
    member: memberRecord,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Strict member-management command shared by browser proof binding and the fixed server adapter. */
export type MemberCommand = z.infer<typeof memberCommand>;
