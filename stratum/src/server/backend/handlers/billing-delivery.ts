import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  billingDeliveryConfiguration,
  type BillingDeliveryConfiguration,
} from "../security/billing-delivery-configuration";
import {
  claimBillingNotice,
  claimBillingReminder,
  readyBillingReminder,
  acceptBillingNotice,
} from "../database/billing-delivery-operations";
import { paymentReference } from "../contracts/payment";
import { brevoMessageId, brevoProviderBinding } from "../security/brevo-evidence";
import {
  billingAttemptBinding,
  billingReminderBinding,
} from "../security/billing-provider-evidence";
import { requireBillingDeliveryBudget } from "../security/billing-delivery-budget";
import { boundedBytes, boundedResponseBytes, CustomerDenied, privateJson } from "../security/http";
const invocation = z.strictObject({
  reference: paymentReference,
  expiresAt: z.number().int().positive(),
});
const scheduleInvocation = z.strictObject({
  next_run: z.string().datetime({ offset: true }).max(64),
});
// Context is platform-supplied metadata, not request JSON. Unknown platform fields are ignored, never trusted as authority.
const publishedDeploy = z.object({
  deploy: z.object({
    context: z.literal("production"),
    published: z.literal(true),
    id: z.string().min(1).max(128),
  }),
});
async function sendNotice(
  config: BillingDeliveryConfiguration,
  request: Request,
  notice: {
    reference: string;
    attemptId: string;
    email: string;
    purpose: "receipt" | "period_ended";
    text: string;
  },
) {
  if (request.signal.aborted) return { state: "unknown" } as const;
  const reminder = notice.purpose === "period_ended";
  const correlation = reminder
    ? billingReminderBinding(notice.reference, notice.attemptId, config.correlationKey)
    : billingAttemptBinding(notice.reference, notice.attemptId, config.correlationKey);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
  const sent = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal,
    headers: {
      "api-key": config.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sender: { email: config.sender },
      to: [{ email: notice.email }],
      subject: reminder
        ? "Your reviewed subscription period has ended"
        : "Your subscription payment reconciliation",
      textContent: notice.text,
      headers: {
        "X-Mailin-custom": `${reminder ? "billing-reminder" : "billing"}:${notice.reference}:${notice.attemptId}:${correlation}`,
      },
    }),
  });
  if (sent.status !== 201) return { state: "unknown" } as const;
  const provider = z
    .strictObject({ messageId: brevoMessageId })
    .parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await boundedResponseBytes(sent, 4096, 3000, signal),
        ),
      ),
    );
  return acceptBillingNotice(
    config,
    request,
    notice.reference,
    notice.attemptId,
    brevoProviderBinding(provider.messageId),
  );
}
/** Fixed one-shot billing receipt sender. No caller recipient/body, code in mail, queue loop or automatic retries.
 * @param request Fixed POST /v1/billing-delivery with fresh bounded raw-body HMAC; never accepts the reminder sentinel.
 * @returns Separate provider acceptance/unknown. Claim commits before network; acceptance evidence commits afterward.
 * @remarks A failed claim never sends. Lost provider response/evidence stays attempted_unknown unless an authenticated
 * original-attempt callback records its own evidence. Neither callback recovery nor any negative outcome permits resend.
 * Receipt and reminder delivery share the existing reviewed distributed minute/day budget without sharing consent.
 */
export async function handleBillingDelivery(request: Request): Promise<Response> {
  let dispatched = false;
  try {
    const config = billingDeliveryConfiguration(runtimeEnvironment());
    if (!config) throw new CustomerDenied(503);
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.origin !== config.appOrigin ||
      url.pathname !== "/v1/billing-delivery" ||
      url.search ||
      url.hash ||
      request.headers.get("host") !== new URL(config.appOrigin).host ||
      request.headers.get("origin") !== config.appOrigin ||
      request.headers.has("cookie") ||
      request.headers.has("authorization") ||
      request.headers.has("content-encoding") ||
      request.headers.get("content-type") !== "application/json"
    )
      throw new CustomerDenied(403);
    const bytes = await boundedBytes(request, 512, 3000),
      signature = request.headers.get("x-billing-delivery") ?? "";
    const expected = createHmac("sha256", config.dispatchKey)
      .update("stratum-billing-receipt-v1:")
      .update(bytes)
      .digest("hex");
    if (
      !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    )
      throw new CustomerDenied(403);
    const command = invocation.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
    if (command.expiresAt <= Date.now() || command.expiresAt > Date.now() + 60000)
      throw new CustomerDenied(403);
    await requireBillingDeliveryBudget(config, request);
    if (request.signal.aborted || command.expiresAt <= Date.now()) throw new CustomerDenied(503);
    const attemptId = randomUUID();
    dispatched = true;
    const claim = await claimBillingNotice(config, request, command.reference, attemptId);
    if (claim.state !== "claimed") return privateJson(claim, claim.state === "unknown" ? 503 : 409);
    if (request.signal.aborted || command.expiresAt <= Date.now())
      return privateJson({ state: "unknown" }, 503);
    const text = `Your subscription payment reconciliation is recorded as ${claim.decision}. Reference: ${claim.reference}. Amount: ${claim.amountMinor} KES minor units.\n${claim.decision === "confirmed" ? `Reviewed period: ${claim.periodStartsAt} to ${claim.periodEndsAt}.` : "Rejection does not refund a transfer. Contact support for an independently reviewed resolution."}\nRead your owned record explicitly at ${config.publicOrigin}/pay/${claim.reference}. This link never authorizes access. A payment/period record is not booking, attendance or enrollment proof.`;
    const evidence = await sendNotice(config, request, {
      reference: claim.reference,
      attemptId: claim.attemptId,
      email: claim.email,
      purpose: "receipt",
      text,
    });
    return privateJson(evidence, evidence.state === "evidence_recorded" ? 200 : 503);
  } catch (error) {
    return privateJson(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof CustomerDenied ? error.status : 503,
    );
  }
}
/** Fixed reviewed platform schedule: at most one separate eligible period-ended notice, never a customer renewal.
 * @param request Netlify scheduled Request, bounded by its entrypoint to30 seconds; method/header contracts are not assumed.
 * @param context Actual platform Context; only production AND current-published deploy metadata can proceed.
 * @returns Generic skipped, provider_accepted, denied or unknown; no recipient, reference, provider identifier or billing record.
 * @remarks next_run is the documented NEXT invocation instant, not customer identity, period authority or proof of automatic
 * execution. Current-published production Run now is indistinguishable from automatic execution and may send only under
 * the same explicit platform/schedule reviews; local/preview/branch/unpublished invocations fail closed. The one-hour source
 * schedule and seven-day604800-second window require review. Neither configuration nor this metadata supplies email consent.
 * Native current ownership/eligibility/choice checks and separate reservation/release COMMITs precede one provider request.
 * An interruption after reservation consumes this attempt without resend. No debt, automatic payment/expiry/renewal, retry,
 * queue draining or cross-invocation catch-up occurs. Shared Free quotas and actual hosted isolation remain external prerequisites.
 */
export async function handleMonthlyReminders(
  request: Request,
  context: unknown,
): Promise<Response> {
  let dispatched = false;
  try {
    if (!publishedDeploy.safeParse(context).success) throw new CustomerDenied(403);
    const config = billingDeliveryConfiguration(runtimeEnvironment());
    if (!config?.remindersReviewed) throw new CustomerDenied(503);
    const scheduled = scheduleInvocation.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(await boundedBytes(request, 512, 3000)),
      ),
    );
    const nextRun = Date.parse(scheduled.next_run),
      observed = Date.now();
    if (nextRun <= observed || nextRun > observed + 3600000) throw new CustomerDenied(403);
    await requireBillingDeliveryBudget(config, request);
    if (request.signal.aborted || nextRun <= Date.now()) throw new CustomerDenied(503);
    dispatched = true;
    const claim = await claimBillingReminder(config, request, randomUUID());
    if (claim.state === "skipped") return privateJson({ state: "skipped" });
    if (claim.state !== "reminder_claimed")
      return privateJson({ state: claim.state }, claim.state === "unknown" ? 503 : 409);
    if (
      request.signal.aborted ||
      Date.parse(claim.periodEndsAt) > Date.now() ||
      Date.parse(claim.expiresAt) <= Date.now()
    )
      return privateJson({ state: "unknown" }, 503);
    const ready = await readyBillingReminder(config, request, claim);
    if (ready.state !== "reminder_ready")
      return privateJson({ state: ready.state }, ready.state === "unknown" ? 503 : 409);
    if (
      request.signal.aborted ||
      Date.parse(ready.expiresAt) <= Date.now() ||
      nextRun <= Date.now()
    )
      return privateJson({ state: "unknown" }, 503);
    const ended = new Intl.DateTimeFormat("en-GB", {
      timeZone: ready.timezone,
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    }).format(new Date(ready.periodEndsAt));
    const text = `Your reviewed subscription period ended at ${ended} (${ready.periodEndsAt}; reviewed timezone ${ready.timezone}).\nYou separately chose one period-ended email for this agreement. No automatic renewal, debt creation, charge or service activation took place.\nRead the owned record and review the current published plan before an explicit new renewal agreement at ${config.publicOrigin}/pay/${ready.reference}. Reference: ${ready.reference}. This link never authorizes access.\nReminder email choices are separate from receipts and marketing and do not carry into renewal agreements. Read your owned reminder choice explicitly to withdraw it; a dispatch already released cannot be recalled. A reminder or payment record does not prove current service eligibility, enrollment, attendance or inbox delivery.`;
    const evidence = await sendNotice(config, request, {
      reference: ready.reference,
      attemptId: ready.attemptId,
      email: ready.email,
      purpose: "period_ended",
      text,
    });
    return privateJson(
      { state: evidence.state === "evidence_recorded" ? "provider_accepted" : evidence.state },
      evidence.state === "evidence_recorded" ? 200 : 503,
    );
  } catch (error) {
    return privateJson(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof CustomerDenied ? error.status : 503,
    );
  }
}
