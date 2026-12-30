import { z } from "zod";
import { paymentPolicy } from "../server/backend/contracts/payment-policy";

/** Fixed reviewed policy/method choices; no credentials, destinations or arbitrary setting keys. */
export const billingSettingsFields = z.strictObject({
  policy: paymentPolicy,
  manualEnabled: z.boolean(),
  paystackEnabled: z.boolean(),
  renewalEnabled: z.boolean(),
});
/** Private latest version; published is independent of the current draft. */
export const billingSettingsRecord = z
  .strictObject({
    version: z.number().int().min(1).max(2147483645),
    state: z.enum(["draft", "approved", "published", "withdrawn"]),
    fields: billingSettingsFields,
    published: z.boolean(),
  })
  .refine((value) => value.state !== "published" || value.published)
  .refine((value) => value.state !== "withdrawn" || !value.published);
/** Cofounder-only native policy commands, bound to fresh own TOTP and the exact stored version. */
export const billingSettingsCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("policy_save"),
    version: z.number().int().min(0).max(2147483644),
    fields: billingSettingsFields,
  }),
  z.strictObject({
    kind: z.literal("policy_approve"),
    version: z.number().int().min(1).max(2147483644),
  }),
  z.strictObject({
    kind: z.literal("policy_publish"),
    version: z.number().int().min(1).max(2147483644),
  }),
  z.strictObject({
    kind: z.literal("policy_withdraw"),
    version: z.number().int().min(1).max(2147483644),
  }),
]);
/** Read/COMMIT evidence; no credential/provider/account activation or public draft is implied. */
export const billingSettingsReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("policy"),
    record: billingSettingsRecord.nullable(),
    security: z.strictObject({
      owner: z.boolean(),
      ownDraft: z.boolean(),
      activeTill: z
        .string()
        .regex(/^\d{5,10}$/)
        .nullable(),
      history: z
        .array(
          z.strictObject({
            version: z.number().int().positive(),
            actor: z.string().uuid(),
            at: z.iso.datetime({ offset: true }),
            till: z.string().regex(/^\d{5,10}$/),
            action: z.enum(["policy_save", "policy_approve", "policy_publish", "policy_withdraw"]),
          }),
        )
        .max(20),
    }),
  }),
  z.strictObject({
    state: z.literal("committed"),
    operation: z.enum(["policy_save", "policy_approve", "policy_publish", "policy_withdraw"]),
    record: billingSettingsRecord,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Strict fixed policy mutation; separate from financial reconciliation. */
export type BillingSettingsCommand = z.infer<typeof billingSettingsCommand>;
/** Latest private settings and retained publication indicator. */
export type BillingSettingsRecord = z.infer<typeof billingSettingsRecord>;
/** Native policy purpose-bound response. */
export type BillingSettingsReply = z.infer<typeof billingSettingsReply>;
