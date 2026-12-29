import { runtimeEnvironment } from "@/lib/runtime-environment";
import { createHmac, timingSafeEqual } from "node:crypto";
import { healthProbeBatch } from "../contracts/health-probe";
import { recordHealthProbe } from "../database/health-probe-operations";
import { readHealthProbeConfiguration } from "../security/health-probe-configuration";
import { boundedBytes, privateJson } from "../security/http";

/** Accepts one fixed machine POST, signed over timestamp/method/path/raw body; no browser or provider callback authority.
 * @param request Exact admin HTTPS host/path, no query/cookies/origin; at most 8 KiB streamed UTF-8 JSON in five seconds.
 * @returns A validated native commit receipt, or generic unavailable/denied/unknown. Never retries or logs input/errors.
 */
export async function handleHealthProbe(request: Request): Promise<Response> {
  let dispatched = false;
  try {
    const configuration = readHealthProbeConfiguration(runtimeEnvironment());
    if (!configuration) return privateJson({ state: "unavailable" }, 503);
    const url = new URL(request.url),
      timestamp = request.headers.get("x-stratum-health-timestamp") ?? "";
    const signature = request.headers.get("x-stratum-health-signature") ?? "";
    if (
      request.method !== "POST" ||
      url.origin !== configuration.appOrigin ||
      url.pathname !== "/v1/health-probe" ||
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
    const bytes = await boundedBytes(request, 8192, 5000);
    const expected = createHmac("sha256", Buffer.from(configuration.hmacKey, "base64url"))
      .update(`${timestamp}\nPOST\n/v1/health-probe\n`)
      .update(bytes)
      .digest();
    if (
      !timingSafeEqual(expected, Buffer.from(signature, "hex")) ||
      Math.abs(Date.now() - Number(timestamp)) > 60000 ||
      request.signal.aborted
    )
      return privateJson({ state: "denied" }, 403);
    const batch = healthProbeBatch.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
    dispatched = true;
    return privateJson(await recordHealthProbe(configuration, batch, request.signal));
  } catch {
    return privateJson({ state: dispatched ? "unknown" : "denied" }, dispatched ? 503 : 400);
  }
}
