import { z } from "zod";
import { publicInquirySubmission } from "./inquiry-contract";
import { publicPlan, formatPlanAmount } from "./public-plan-contract";

/** Exact optional public snapshot reference, not price acceptance or booking authority. */
export const inquiryPlanReference = z.strictObject({
  publicId: publicPlan.shape.publicId,
  version: publicPlan.shape.version,
  name: publicPlan.shape.fields.shape.name,
  amountMinor: publicPlan.shape.fields.shape.amountMinor,
  termsVersion: publicPlan.shape.fields.shape.termsVersion,
});
/** Public display fields attached as untrusted descriptive text to an Academy request. */
export type InquiryPlanReference = z.infer<typeof inquiryPlanReference>;
/** Only a canonical public ID and positive bounded viewed version may select a plan for discussion. */
export const academyPlanSelection = z.strictObject({
  plan: publicPlan.shape.publicId,
  version: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .transform(Number)
    .pipe(publicPlan.shape.version),
});

/** Presentation purpose only; all requests use the existing six-field inquiry wire contract. */
export type InquiryRequestKind = "question" | "project" | "academy" | "workshop";
const text = (maximum: number) =>
  z
    .string()
    .trim()
    .max(maximum)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const singleLine = (maximum: number) => text(maximum).refine((value) => !/[\r\n]/.test(value));
const project = z.strictObject({
  area: z.enum(["electronics", "firmware", "connected systems", "automation", "other"]),
  goal: text(1600).min(1),
  constraints: text(800),
  budget: singleLine(120),
  timeline: singleLine(160),
});
const booking = z
  .strictObject({
    topic: singleLine(200).min(1),
    preferredDate: z
      .string()
      .max(10)
      .refine((value) => value === "" || validDate(value)),
    preferredTime: singleLine(120),
    timezone: singleLine(80),
    participants: z.coerce.number().int().min(1).max(100),
    notes: text(1200),
  })
  .refine((value) => !value.preferredTime || Boolean(value.timezone), {
    message: "State the timezone for a preferred time.",
    path: ["timezone"],
  });

function validDate(value: string): boolean {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.slice(0, 4) < "2000" ||
    value.slice(0, 4) > "2199"
  )
    return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Compiles a reviewed project/booking request into existing bounded plain inquiry text.
 * @param kind Fixed presentation purpose; question uses the original message/interest fields.
 * @param data Local form fields, never authoritative availability, course IDs, prices or consent.
 * @param source Existing contact/home source; purpose is descriptive text, not a new database kind.
 * @param submissionKey One UUID retained through review and its single submission attempt.
 * @param selectedPlan Optional validated current public Academy snapshot, shown again in exact review; not authority.
 * @returns Strict existing inquiry payload, at most 4000 message characters.
 * @throws Zod validation error for invalid/oversized input, impossible dates or missing timezones;
 * Error if a plan reference is supplied for a non-Academy request.
 * @remarks Request headings remain untrusted visitor text. Storage does not reserve capacity,
 * confirm a booking, fetch links or establish project acceptance; no new persistence contract.
 */
export function prepareInquiryRequest(
  kind: InquiryRequestKind,
  data: FormData,
  source: "contact" | "home",
  submissionKey: string,
  selectedPlan?: InquiryPlanReference | null,
) {
  const reference = selectedPlan == null ? null : inquiryPlanReference.parse(selectedPlan);
  if (reference && kind !== "academy")
    throw new Error("Plan discussion requires an Academy request.");
  const value = (key: string) => data.get(key) ?? "";
  let message: string;
  let interest: "general" | "studio" | "academy";
  if (kind === "question") {
    return publicInquirySubmission.parse({
      submissionKey,
      source,
      email: value("email"),
      name: value("name"),
      interest: value("interest"),
      message: value("message"),
    });
  }
  if (kind === "project") {
    const fields = project.parse({
      area: value("area"),
      goal: value("goal"),
      constraints: value("constraints"),
      budget: value("budget"),
      timeline: value("timeline"),
    });
    interest = "studio";
    message = [
      "Project brief request — scope is not accepted.",
      `Area: ${fields.area}`,
      `Goal:\n${fields.goal}`,
      `Technical constraints / hardware:\n${fields.constraints || "Not specified"}`,
      `Budget preference: ${fields.budget || "To discuss"}`,
      `Timeline preference: ${fields.timeline || "To discuss"}`,
    ].join("\n\n");
  } else {
    const fields = booking.parse({
      topic: value("topic"),
      preferredDate: value("preferredDate"),
      preferredTime: value("preferredTime"),
      timezone: value("timezone"),
      participants: value("participants"),
      notes: value("notes"),
    });
    interest = kind === "academy" ? "academy" : "studio";
    message = [
      kind === "academy"
        ? "Academy session request — no place or enrollment confirmed."
        : "Accompanied workshop visit request — no visit confirmed.",
      ...(reference
        ? [
            `Plan discussion reference (visitor-supplied, not acceptance): ${reference.name}\nPublic plan ID: ${reference.publicId}\nViewed publication version: ${reference.version}\nDisplayed monthly amount: ${formatPlanAmount(reference.amountMinor)}; kits excluded\nCustomer terms reference: ${reference.termsVersion}\nStaff must recheck current publication, scope and availability separately.`,
          ]
        : []),
      `Topic: ${fields.topic}`,
      `Preferred date: ${fields.preferredDate || "To discuss"}`,
      `Preferred time: ${fields.preferredTime || "To discuss"}`,
      `Timezone: ${fields.timezone || "To discuss"}`,
      `Proposed group size: ${fields.participants} (not approved capacity)`,
      `Additional notes:\n${fields.notes || "None"}`,
    ].join("\n\n");
  }
  return publicInquirySubmission.parse({
    submissionKey,
    source,
    email: value("email"),
    name: value("name"),
    interest,
    message,
  });
}
