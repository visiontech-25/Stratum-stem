import { z } from "zod";
import { memberSection } from "./member-contract";
import {
  invitationDeliveryState,
  invitationDeliveryReply,
} from "../server/backend/contracts/invitation-delivery";
const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const version = z.number().int().min(1).max(999_999_999_999_998);
const sections = z
  .array(memberSection)
  .max(9)
  .refine((items) => new Set(items).size === items.length);
const fields = z.strictObject({
  intendedUserId: id,
  email: z
    .string()
    .email()
    .max(320)
    .refine((value) => value === value.toLowerCase().trim()),
  targetKind: z.enum(["cofounder", "staff"]),
  role: z.enum(["editor", "viewer"]),
  sections,
});
/** Staff-selected intended existing verified Auth identity; no superuser, metadata promotion or email-only identity merge. */
export const invitationCommand = z.discriminatedUnion("kind", [
  z
    .strictObject({ kind: z.literal("create"), id, version: z.literal(0), fields })
    .refine(
      (command) =>
        command.fields.targetKind !== "cofounder" ||
        (command.fields.role === "editor" && command.fields.sections.length === 0),
    ),
  z.strictObject({ kind: z.literal("resend"), id, version }),
  z.strictObject({ kind: z.literal("revoke"), id, version }),
  z.strictObject({ kind: z.literal("deliver"), id, version }),
]);
/** Exact private lifecycle record; no token digest/envelope/acceptance credential is projected. */
export const invitationRecord = z.strictObject({
  id,
  intendedUserId: id.nullable(),
  email: z.string().min(3).max(320),
  targetKind: z.enum(["cofounder", "staff"]),
  role: z.enum(["editor", "viewer"]),
  sections,
  state: z.enum(["pending", "accepted", "revoked"]),
  version: z.number().int().min(1).max(999_999_999_999_999),
  expiresAt: z
    .string()
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value))),
  delivery: invitationDeliveryState,
  manageable: z.boolean(),
  deliverable: z.boolean(),
});
/** Purpose-specific invitation pages/commits; provider acceptance is never membership acceptance or inbox proof. */
export const invitationReply = z.discriminatedUnion("state", [
  z
    .strictObject({
      state: z.literal("invitations"),
      invitations: z.array(invitationRecord).max(50),
      next: id.nullable(),
    })
    .refine(
      (reply) =>
        new Set(reply.invitations.map((item) => item.id)).size === reply.invitations.length &&
        (!reply.next ||
          (reply.invitations.length === 50 && reply.invitations[49].id === reply.next)),
    ),
  z
    .strictObject({
      state: z.literal("committed"),
      operation: z.enum(["create", "resend", "revoke", "deliver"]),
      invitation: invitationRecord,
      deliveryEvidence: invitationDeliveryReply.optional(),
    })
    .refine(
      (reply) =>
        reply.deliveryEvidence === undefined ||
        (reply.operation === "deliver" &&
          (reply.deliveryEvidence.state !== "evidence_recorded" ||
            reply.deliveryEvidence.id === reply.invitation.id)),
    ),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Browser request binds proposed identity/access/version before server-only delivery evidence is attached. */
export type InvitationCommand = z.infer<typeof invitationCommand>;
