import { z } from "zod";

export const planId = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
export const planFields = z.strictObject({
  destination: z.literal("academy.subscription_plans"),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000),
  amountMinor: z.number().int().min(1).max(100_000_000),
  currency: z.literal("KES"),
  period: z.literal("month"),
  kitsIncluded: z.literal(false),
  inclusions: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
  exclusions: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
  termsVersion: z.string().trim().min(1).max(80),
  termsSummary: z.string().trim().min(1).max(2000),
  position: z.number().int().min(0).max(999),
  reviewReference: z.string().trim().min(1).max(200),
});
export const planCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("save"),
    id: planId,
    version: z.number().int().min(0).max(2147483644),
    fields: planFields,
  }),
  z.strictObject({
    kind: z.enum(["approve", "publish", "withdraw"]),
    id: planId,
    version: z.number().int().min(1).max(2147483644),
  }),
]);
export type PlanCommand = z.infer<typeof planCommand>;
export const planRecord = z.strictObject({
  id: planId,
  version: z.number().int().min(1).max(2147483645),
  state: z.enum(["draft", "approved", "published", "withdrawn"]),
  fields: planFields,
  published: z.boolean(),
});
/** Formats a bounded KES minor-unit amount for local price review without floating-point arithmetic.
 * @param amountMinor Integer 1–100,000,000; 100 minor units equals KES 1.00.
 * @returns Currency-labelled amount with two fractional digits; e.g. 125050 yields KES 1,250.50.
 * @throws Error outside the fixed plan amount contract. Display never authorizes a charge.
 */
export function formatPlanAmount(amountMinor: number): string {
  if (!Number.isInteger(amountMinor) || amountMinor < 1 || amountMinor > 100000000)
    throw new Error("Invalid plan amount.");
  const whole = Math.floor(amountMinor / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `KES ${whole}.${String(amountMinor % 100).padStart(2, "0")}`;
}

export const planReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("listed"), records: z.array(planRecord).max(100) }),
  z.strictObject({ state: z.literal("committed"), record: planRecord }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
