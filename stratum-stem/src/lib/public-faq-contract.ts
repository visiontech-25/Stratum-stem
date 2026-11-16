import { z } from "zod";

export const publicFaqDestination = z.enum(["home.faq", "academy.faq"]);
export const publicFaq = z.strictObject({
  publicId: z
    .string()
    .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  version: z.number().int().min(1).max(2147483645),
  fields: z.strictObject({
    destination: publicFaqDestination,
    question: z.string().min(1).max(300),
    answer: z.string().min(1).max(4000),
    position: z.number().int().min(0).max(999),
  }),
});
export type PublicFaqDestination = z.infer<typeof publicFaqDestination>;
export type PublicFaqResult =
  | { state: "disabled" }
  | { state: "unavailable" }
  | { state: "published"; faqs: z.infer<typeof publicFaq>[] };

/** Default-off FAQ-only read/presentation gates, never private draft or testimonial authority. */
export function publicFaqEnabled(environment: Readonly<Record<string, string | undefined>>) {
  return ["PUBLIC_FAQ_PROJECTION_REVIEWED", "PUBLIC_FAQ_PRESENTATION_REVIEWED"].every(
    (key) => environment[key] === "true",
  );
}
