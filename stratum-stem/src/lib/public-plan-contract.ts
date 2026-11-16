import { z } from "zod";

export const publicPlan = z.strictObject({
  publicId: z
    .string()
    .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  version: z.number().int().min(1).max(2147483645),
  fields: z.strictObject({
    destination: z.literal("academy.subscription_plans"),
    name: z.string().min(1).max(120),
    description: z.string().max(1000),
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    period: z.literal("month"),
    kitsIncluded: z.literal(false),
    inclusions: z.array(z.string().min(1).max(200)).min(1).max(20),
    exclusions: z.array(z.string().min(1).max(200)).min(1).max(20),
    termsVersion: z.string().min(1).max(80),
    termsSummary: z.string().min(1).max(2000),
    position: z.number().int().min(0).max(999),
  }),
});
export type PublicPlan = z.infer<typeof publicPlan>;
export type PublicPlanResult =
  { state: "disabled" } | { state: "unavailable" } | { state: "published"; plans: PublicPlan[] };

/** Default-off published pricing read/presentation gates; never payment method/provider configuration. */
export function publicPlanEnabled(environment: Readonly<Record<string, string | undefined>>) {
  return ["PUBLIC_PLAN_PROJECTION_REVIEWED", "PUBLIC_PLAN_PRESENTATION_REVIEWED"].every(
    (key) => environment[key] === "true",
  );
}

/** Formats positive bounded KES minor units exactly using integer division, not floating-point money.
 * @param amountMinor Integer from 1 to 100,000,000; 100 means KES 1.00.
 * @returns Currency-labelled shilling amount with two fractional digits.
 * @throws Error outside the published contract. Example: formatPlanAmount(125050) returns "KES 1,250.50".
 */
export function formatPlanAmount(amountMinor: number): string {
  if (!Number.isInteger(amountMinor) || amountMinor < 1 || amountMinor > 100000000)
    throw new Error("Invalid published price.");
  const whole = Math.floor(amountMinor / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `KES ${whole}.${String(amountMinor % 100).padStart(2, "0")}`;
}
