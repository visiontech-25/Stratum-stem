import { z } from "zod";

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value))
    .nullable();
/** Sanitized published contact only. Fixed canonical links, no private reference/actor/draft IDs or arbitrary keys. */
export const publishedContact = z
  .strictObject({
    whatsappUrl: text(300).refine(
      (value) =>
        value === null ||
        /^https:\/\/(?:chat\.whatsapp\.com\/[A-Za-z0-9]{10,40}|wa\.me\/[0-9]{7,15}|api\.whatsapp\.com\/send\?phone=[0-9]{7,15})$/.test(
          value,
        ),
    ),
    whatsappEnabled: z.boolean(),
    email: text(120).refine(
      (value) =>
        value === null ||
        /^[A-Za-z0-9._+-]+@[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*\.[A-Za-z]{2,63}$/.test(value),
    ),
    phone: text(24).refine((value) => value === null || /^\+?[0-9][0-9 ()-]{6,22}$/.test(value)),
    location: text(160),
  })
  .refine((value) => !value.whatsappEnabled || value.whatsappUrl !== null);
/** Fixed projection receipt; null/null is a genuine empty snapshot, never fallback permission. */
export const publicContactReceipt = z
  .strictObject({
    state: z.literal("published"),
    version: z.number().int().min(1).max(2147483645).nullable(),
    contact: publishedContact.nullable(),
  })
  .refine((value) => (value.version === null) === (value.contact === null));
/** Distinguishes review/configuration disabled, transport unavailable and genuine published/empty snapshot. */
export type PublicContactSettingsResult =
  { state: "disabled" } | { state: "unavailable" } | z.infer<typeof publicContactReceipt>;
/** Fixed public contact presentation shape; null is absence, not an invented organization channel. */
export type PublishedContact = z.infer<typeof publishedContact>;
/** Two genuine default-off gates, independent of inquiry confirmation or provider delivery authority. */
export function publicContactSettingsEnabled(
  environment: Readonly<Record<string, string | undefined>>,
) {
  return [
    "PUBLIC_CONTACT_SETTINGS_PROJECTION_REVIEWED",
    "PUBLIC_CONTACT_SETTINGS_PRESENTATION_REVIEWED",
  ].every((key) => environment[key] === "true");
}
/** Extracts reviewed public fields or empty disabled fields, with no legacy environment fallback.
 * @param result Strict published reader outcome.
 * @returns Safe absent fields when disabled/unavailable/empty; does not conceal result state from callers.
 */
export function presentedContact(result: PublicContactSettingsResult): PublishedContact {
  return result.state === "published" && result.contact
    ? result.contact
    : { whatsappUrl: null, whatsappEnabled: false, email: null, phone: null, location: null };
}
