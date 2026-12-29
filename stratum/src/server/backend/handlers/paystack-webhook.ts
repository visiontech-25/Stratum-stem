import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { paystackWebhookConfiguration } from "../security/paystack-configuration";
import { verifyPaystackSignature } from "../security/paystack-signature";
import { boundedBytes, boundedResponseBytes, CustomerDenied, privateJson } from "../security/http";
import { paystackReference, verifyPaystack } from "../paystack-provider";
import { acceptPaystackEvent, recordPaystackSuccess } from "../database/paystack-operations";
// Only the reviewed charge-success envelope is actionable. Extra provider fields are discarded, never persisted.
const event = z.object({
  event: z.literal("charge.success"),
  data: z.object({ reference: paystackReference }),
});
/** Fixed raw-byte authenticated webhook with durable acceptance before any success acknowledgement.
 * @param request Provider-only POST, fixed path, no cookies/customer bearer or browser Origin.
 * @returns 200 only after acknowledged durable authenticated event and verification evidence (or retained verified replay).
 * @remarks Verification outages get 503 so provider replay can resume read-only verification. No initialization,
 * charge, refund, mail or automatic period activation occurs. Raw payload is hashed, not stored/logged.
 */
export async function handlePaystackWebhook(request: Request): Promise<Response> {
  try {
    const config = paystackWebhookConfiguration(runtimeEnvironment());
    if (!config) throw new CustomerDenied();
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.origin !== config.appOrigin ||
      url.pathname !== "/v1/paystack-webhook" ||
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
      throw new CustomerDenied(400);
    const bytes = await boundedBytes(request, 262144, 3000);
    if (!verifyPaystackSignature(request.headers, bytes, config.signature, Date.now()))
      throw new CustomerDenied(401);
    let parsed;
    try {
      parsed = event.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    } catch {
      throw new CustomerDenied(400);
    }
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(2500)]);
    const budget = await fetch(config.budgetUrl, {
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
        "{stratum-paystack-webhook}:minute",
      ]),
    });
    if (budget.status !== 200) throw new CustomerDenied();
    const allowed = z
      .strictObject({ result: z.union([z.literal(0), z.literal(1)]) })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await boundedResponseBytes(budget, 2048, 1500, signal),
          ),
        ),
      );
    if (allowed.result !== 1) throw new CustomerDenied(429);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const retained = await acceptPaystackEvent(config, request, parsed.data.reference, digest);
    if (retained.state !== "event_retained") return privateJson({ state: "unavailable" }, 503);
    if (retained.verified) return privateJson({ state: "accepted", activation: "not_recorded" });
    const success = await verifyPaystack(config.apiSecret, retained.expected, request.signal);
    const recorded = await recordPaystackSuccess(config, request, digest, success);
    if (recorded.state !== "transfer_verified") return privateJson({ state: "unavailable" }, 503);
    return privateJson({ state: "accepted", activation: "not_recorded" });
  } catch (error) {
    return privateJson(
      { state: "unavailable" },
      error instanceof CustomerDenied ? error.status : 503,
    );
  }
}
