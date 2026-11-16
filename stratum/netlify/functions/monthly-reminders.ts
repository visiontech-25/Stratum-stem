import { handleMonthlyReminders } from "../../src/server/backend/handlers/billing-delivery";

/** Thin Netlify-only schedule entrypoint, not an incoming HTTP route or public cron URL.
 * @param request Documented scheduled Request containing the next_run JSON instant.
 * @param context Genuine platform metadata; production/current-published checks precede sender work.
 * @returns Generic private one-notice outcome; no customer or provider identifiers.
 * @remarks The30-second combined deadline covers body, shared budget, native claim/release, one Brevo request and evidence.
 * The source schedule is hourly at minute7 UTC, not a bulk monthly debt job. All reminder reviews default off. No automatic
 * execution, published deployment, Free entitlement or hosted secret isolation is established by this file. Current production
 * manual Run now requires the same reviewed boundary and cannot be identified as automatic-only from the documented fields.
 */
export default async function monthlyReminders(
  request: Request,
  context: unknown,
): Promise<Response> {
  return handleMonthlyReminders(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]) }),
    context,
  );
}
export const config = { schedule: "7 * * * *" };
