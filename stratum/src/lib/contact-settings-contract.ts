import { z } from "zod";

const optionalText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value))
    .nullable();
const whatsapp =
  /^https:\/\/(?:chat\.whatsapp\.com\/[A-Za-z0-9]{10,40}|wa\.me\/[0-9]{7,15}|api\.whatsapp\.com\/send\?phone=[0-9]{7,15})$/;
const email = /^[A-Za-z0-9._+-]+@[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*\.[A-Za-z]{2,63}$/;
/** Five public contact fields only; null removes a value. WhatsApp accepts fixed canonical HTTPS forms,
 * no extra queries/fragments/message text. This validates syntax, not ownership or response availability.
 */
export const contactFields = z
  .strictObject({
    whatsappUrl: optionalText(300).refine((value) => value === null || whatsapp.test(value)),
    whatsappEnabled: z.boolean(),
    email: optionalText(120).refine((value) => value === null || email.test(value)),
    phone: optionalText(24).refine(
      (value) => value === null || /^\+?[0-9][0-9 ()-]{6,22}$/.test(value),
    ),
    location: optionalText(160),
  })
  .refine((value) => !value.whatsappEnabled || value.whatsappUrl !== null);
/** Fixed contact draft, including a genuine private review reference never projected publicly. */
export const contactDraft = z.strictObject({
  contact: contactFields,
  reviewReference: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)),
});
/** Stored current contact version; a draft and its independent public snapshot can coexist. */
export const contactRecord = z.strictObject({
  version: z.number().int().min(1).max(2147483645),
  state: z.enum(["draft", "approved", "published", "withdrawn"]),
  fields: contactDraft,
  published: z.boolean(),
});
/** Exact singleton contact mutation; version zero is permitted only for its first save. */
export const contactCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    version: z.number().int().min(0).max(2147483644),
    fields: contactDraft,
  }),
  z.strictObject({ kind: z.literal("approve"), version: z.number().int().min(1).max(2147483644) }),
  z.strictObject({ kind: z.literal("publish"), version: z.number().int().min(1).max(2147483644) }),
  z.strictObject({ kind: z.literal("withdraw"), version: z.number().int().min(1).max(2147483644) }),
]);
/** Command bound before own-TOTP verification; no generic settings keys or URLs. */
export type ContactCommand = z.infer<typeof contactCommand>;
/** Native current-read or acknowledged mutation receipt; unknown is not permission to retry. */
export const contactReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("read"), record: contactRecord.nullable() }),
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum(["save", "approve", "publish", "withdraw"]),
    record: contactRecord,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
