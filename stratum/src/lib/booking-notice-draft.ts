import { z } from "zod";

const plain = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
const instant = z
  .string()
  .datetime({ offset: true })
  .max(64)
  .refine((value) => Number.isFinite(Date.parse(value)));
/** Local staff coordination draft only; reviewed external evidence does not become native availability. */
export const bookingNoticeDraft = z
  .strictObject({
    stage: z.enum(["proposal", "cancellation"]),
    startsAt: instant,
    endsAt: instant,
    timezone: plain(80).refine((value) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }),
    operator: plain(160),
    venue: plain(300),
    preparation: plain(500),
    safety: plain(500),
  })
  .refine(
    (value) =>
      Date.parse(value.endsAt) > Date.parse(value.startsAt) &&
      Date.parse(value.endsAt) - Date.parse(value.startsAt) <= 86400000,
  );
/** Produces an unsent bounded public reply from supplied operator-reviewed facts, without private references.
 * @param candidate Exact coordination fields with explicit offsets/IANA zone and up to 24-hour duration.
 * @returns Plain draft text for the existing inquiry reply/own-TOTP/send workflow.
 * @throws ZodError for incomplete facts, invalid zone/interval or oversized reply. No record, slot or notification is created.
 * Confirmation is deliberately not a draft stage: external availability references are not native conflict evidence.
 */
export function composeBookingNotice(candidate: z.infer<typeof bookingNoticeDraft>): string {
  const draft = bookingNoticeDraft.parse(candidate);
  const heading =
    draft.stage === "proposal"
      ? "Proposed session/visit — NOT CONFIRMED"
      : "Cancellation notice for previously agreed arrangements";
  // No typed reference can unlock confirmation: there is no native availability/conflict authority yet.
  const message = `${heading}\nStart: ${draft.startsAt}\nEnd: ${draft.endsAt}\nTime zone: ${draft.timezone}\nResponsible operator: ${draft.operator}\nVenue/mode: ${draft.venue}\nPreparation: ${draft.preparation}\nSafety/accompaniment: ${draft.safety}\n${draft.stage === "proposal" ? "Please agree the details separately. Do not travel or assume a slot is reserved." : "Do not attend using the earlier arrangements. Any replacement needs separate agreement. This notice does not cancel a third-party provider reservation."}`;
  return z.string().max(4000).parse(message);
}
