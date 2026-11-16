import { z } from "zod";

/** App-local public wire contract; independent checkout, no backend/private contract import. */
export const publicInquirySubmission = z.strictObject({
  submissionKey: z.string().uuid(),
  source: z.enum(["contact", "home"]),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .regex(/^[\x21-\x7e]+$/),
  name: z
    .string()
    .trim()
    .max(100)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
  interest: z.enum(["general", "studio", "academy"]),
  message: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)),
});
export const publicInquiryReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("received"), receipt: z.string().uuid() }),
  z.strictObject({ state: z.literal("confirmed") }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
export type InquiryPresentation = { state: "disabled" } | { state: "ready"; nonce: string };
