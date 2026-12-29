import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { cacheInvocation, cachePublicReceipt } from "../contracts/cache-invalidation";
import { cacheDeliveryConfiguration } from "../security/cache-invalidation-configuration";
import {
  claimCacheInvalidation,
  recordCacheInvalidation,
} from "../database/cache-invalidation-operations";
import { boundedBytes, boundedResponseBytes, CustomerDenied, privateJson } from "../security/http";

/** Authenticated admin-owned one-item cache dispatcher, never a browser queue drain or deploy tool.
 * @param request Fixed POST /v1/cache-invalidation with bounded expiring header-HMAC invocation.
 * @returns Durable claim/evidence outcome; no live-page refresh/withdrawal-bound promise.
 * @remarks Only the configured public app /api/revalidate is contacted, with narrow separate secret and
 * tags/event/attempt identifiers. Lost claim is not retried. Later native retries are bounded and safe only
 * for these cache operations; no content, mail, payment or credential operation can use this mechanism.
 */
export async function handleCacheInvalidation(request: Request): Promise<Response> {
  let claimDispatched = false;
  try {
    const config = cacheDeliveryConfiguration(runtimeEnvironment());
    if (!config) throw new CustomerDenied(503);
    const url = new URL(request.url);
    if (
      request.method !== "POST" ||
      url.origin !== config.appOrigin ||
      url.pathname !== "/v1/cache-invalidation" ||
      url.search ||
      request.headers.get("host") !== new URL(config.appOrigin).host ||
      request.headers.get("origin") !== config.appOrigin ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      request.headers.has("authorization") ||
      request.headers.get("content-type") !== "application/json"
    )
      throw new CustomerDenied(403);
    const declared = request.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 512))
      throw new CustomerDenied(413);
    const bytes = await boundedBytes(request, 512, 3000),
      supplied = request.headers.get("x-cache-delivery") ?? "";
    const expected = createHmac("sha256", config.deliveryKey)
      .update("stratum-cache-invalidation-v1:")
      .update(bytes)
      .digest("hex");
    if (
      !/^[a-f0-9]{64}$/.test(supplied) ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))
    )
      throw new CustomerDenied(403);
    const invocation = cacheInvocation.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
    if (
      invocation.expiresAt <= Date.now() ||
      invocation.expiresAt > Date.now() + 60000 ||
      request.signal.aborted
    )
      throw new CustomerDenied(403);
    // Authenticated attempts (including idle/replays) count before SQL. A failed budget never spends native authority.
    const budgetDeadline = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
    const budgetResponse = await fetch(config.budgetUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: budgetDeadline,
      headers: {
        Authorization: `Bearer ${config.budgetToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "EVAL",
        "local m=redis.call('INCR',KEYS[1]); if m==1 then redis.call('EXPIRE',KEYS[1],60) end local d=redis.call('INCR',KEYS[2]); if d==1 then redis.call('EXPIRE',KEYS[2],86400) end if m>30 or d>1000 then return 0 end return 1",
        "2",
        "{stratum-cache-delivery}:minute",
        "{stratum-cache-delivery}:day",
      ]),
    });
    if (budgetResponse.status !== 200) throw new CustomerDenied(503);
    const budget = z
      .strictObject({ result: z.union([z.literal(0), z.literal(1)]) })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await boundedResponseBytes(budgetResponse, 2048, 2500, budgetDeadline),
          ),
        ),
      );
    if (budgetDeadline.aborted || invocation.expiresAt <= Date.now()) throw new CustomerDenied(503);
    if (budget.result !== 1) throw new CustomerDenied(429);
    claimDispatched = true;
    const claim = await claimCacheInvalidation(config, request, invocation.attemptId);
    if (claim.state !== "claimed")
      return privateJson(
        claim,
        claim.state === "unknown" ? 503 : claim.state === "denied" ? 409 : 200,
      );
    let outcome: "unknown" | "invalidation_requested" = "unknown";
    try {
      if (request.signal.aborted || invocation.expiresAt <= Date.now())
        throw new Error("Cache delivery interrupted.");
      const deadline = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
      const response = await fetch(`${config.publicOrigin}/api/revalidate`, {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal: deadline,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-revalidate-secret": config.revalidateSecret,
          "x-revalidation-event": claim.id,
          "x-revalidation-attempt": claim.attemptId,
        },
        body: JSON.stringify({ tags: claim.tags }),
      });
      if (
        response.status !== 200 ||
        response.headers.get("content-type")?.split(";")[0] !== "application/json"
      )
        throw new Error("Cache receipt unavailable.");
      const receipt = cachePublicReceipt.parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await boundedResponseBytes(response, 2048, 3000, deadline),
          ),
        ),
      );
      if (
        deadline.aborted ||
        receipt.eventId !== claim.id ||
        receipt.attemptId !== claim.attemptId ||
        JSON.stringify(receipt.tags) !== JSON.stringify(claim.tags)
      )
        throw new Error("Cache receipt mismatch.");
      outcome = "invalidation_requested";
    } catch {
      /* Preserve unknown; safe-cache retry requires a later native due claim, never this request's loop. */
    }
    const evidence = await recordCacheInvalidation(config, request, {
      id: claim.id,
      attemptId: claim.attemptId,
      outcome,
      tags: claim.tags,
    });
    return privateJson(evidence, evidence.state === "evidence_recorded" ? 200 : 503);
  } catch (error) {
    return privateJson(
      { state: claimDispatched ? "unknown" : "denied" },
      claimDispatched ? 503 : error instanceof CustomerDenied ? error.status : 503,
    );
  }
}
