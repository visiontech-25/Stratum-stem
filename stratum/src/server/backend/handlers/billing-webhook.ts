import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { z } from "zod";
import { billingEvidenceConfiguration } from "../security/billing-evidence-configuration";
import { verifyBrevoWebhook } from "../security/brevo-evidence";
import { billingWebhookEvidence } from "../security/billing-provider-evidence";
import { recordBillingEvidence } from "../database/billing-evidence-operations";
import { boundedBytes, boundedResponseBytes, CustomerDenied, privateJson } from "../security/http";

/** Fixed evidence-only Brevo callback: dedicated header, original-send MAC, bounded native deduplication.
 * @param request Provider POST on the configured admin origin/path, without browser credentials or Origin.
 * @returns Generic no-store200 only after acknowledged retained evidence; unavailable outcomes use503 for provider retry.
 * @remarks Webhook retries record evidence only. No API key, claim, recipient lookup, sending, charging or period activation.
 */
export async function handleBillingWebhook(request: Request): Promise<Response> {
  let dispatched = false;
  try {
    const config = billingEvidenceConfiguration(runtimeEnvironment());
    if (!config) throw new CustomerDenied(503);
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.origin !== config.appOrigin ||
      url.pathname !== "/v1/billing-webhook" ||
      url.search ||
      url.hash ||
      request.headers.get("host") !== new URL(config.appOrigin).host ||
      request.headers.has("cookie") ||
      request.headers.has("authorization") ||
      request.headers.has("origin") ||
      request.headers.has("content-encoding") ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        request.headers.get("content-type") ?? "",
      )
    )
      throw new CustomerDenied(403);
    verifyBrevoWebhook(request.headers, config.webhookToken);
    const bytes = await boundedBytes(request, 16384, 3000);
    const evidence = billingWebhookEvidence(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      config.correlationKey,
      config.remindersReviewed,
    );
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(2500)]);
    const response = await fetch(config.budgetUrl, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal,
      headers: {
        Authorization: `Bearer ${config.budgetToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "EVAL",
        "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end if n>60 then return 0 end return 1",
        "1",
        "{stratum-billing-evidence}:minute",
      ]),
    });
    if (response.status !== 200) throw new CustomerDenied(503);
    const budget = z
      .strictObject({ result: z.union([z.literal(0), z.literal(1)]) })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await boundedResponseBytes(response, 2048, 1500, signal),
          ),
        ),
      );
    if (budget.result !== 1) throw new CustomerDenied(429);
    if (request.signal.aborted) throw new CustomerDenied(503);
    dispatched = true;
    const retained = await recordBillingEvidence(config, request, evidence);
    return privateJson(
      { state: retained.state === "evidence_recorded" ? "recorded" : retained.state },
      retained.state === "evidence_recorded" ? 200 : 503,
    );
  } catch (error) {
    return privateJson(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof CustomerDenied ? error.status : 400,
    );
  }
}
