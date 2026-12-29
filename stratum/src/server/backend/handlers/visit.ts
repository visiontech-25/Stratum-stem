import { runtimeEnvironment } from "@/lib/runtime-environment";
import { createHmac, timingSafeEqual } from "node:crypto";
import { visitEvent } from "../contracts/visit";
import { recordVisit } from "../database/visit-operations";
import { readVisitConfiguration } from "../security/visit-configuration";
import { boundedBytes, privateJson } from "../security/http";

/** Fixed machine ingress for consented optional visits, signed over timestamp/method/path/raw body.
 * @param request Exact admin HTTPS POST /v1/visits, no query/cookie/origin; at most2 KiB in five seconds.
 * @returns Native receipt or generic denied/unavailable/unknown. No input/error logging or automatic retry.
 */
export async function handleVisit(request: Request): Promise<Response> {
  let dispatched = false;
  try {
    const configuration = readVisitConfiguration(runtimeEnvironment());
    if (!configuration) return privateJson({ state: "unavailable" }, 503);
    const url = new URL(request.url),
      timestamp = request.headers.get("x-stratum-visits-timestamp") ?? "";
    const signature = request.headers.get("x-stratum-visits-signature") ?? "";
    if (
      request.method !== "POST" ||
      url.origin !== configuration.appOrigin ||
      url.pathname !== "/v1/visits" ||
      url.search ||
      request.headers.get("host") !== new URL(configuration.appOrigin).host ||
      request.headers.has("cookie") ||
      request.headers.has("origin") ||
      request.headers.has("sec-fetch-site") ||
      request.headers.has("authorization") ||
      request.headers.get("content-type") !== "application/json" ||
      !/^\d{13}$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp)) > 60000 ||
      !/^[a-f0-9]{64}$/.test(signature)
    )
      return privateJson({ state: "denied" }, 403);
    const bytes = await boundedBytes(request, 2048, 5000);
    const expected = createHmac("sha256", Buffer.from(configuration.hmacKey, "base64url"))
      .update(`${timestamp}\nPOST\n/v1/visits\n`)
      .update(bytes)
      .digest();
    if (
      !timingSafeEqual(expected, Buffer.from(signature, "hex")) ||
      Math.abs(Date.now() - Number(timestamp)) > 60000 ||
      request.signal.aborted
    )
      return privateJson({ state: "denied" }, 403);
    const event = visitEvent.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
    dispatched = true;
    return privateJson(await recordVisit(configuration, event, request.signal));
  } catch {
    return privateJson({ state: dispatched ? "unknown" : "denied" }, dispatched ? 503 : 400);
  }
}
