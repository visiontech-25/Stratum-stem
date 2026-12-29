import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { readIotConfiguration } from "./iot-configuration";
import { iotProjectSlug, iotPublicReply } from "./iot-public-contract";
import { claimIotLive, recordIotLive } from "./iot-database";
import { openIotConnection } from "./iot-envelope";
import { readIotMqtt } from "./iot-mqtt";
import { boundedBytes, privateJson } from "../server/backend/security/http";

/** Signed fixed server-to-server public acquisition; no cookies, actor identity, topics or broker URLs are accepted.
 * @param request Exact POST /v1/iot-live with a 60-second raw-body HMAC and at most512 JSON bytes.
 * @returns Only current verified/published measurements or waiting/offline/unavailable; never the private acquisition claim.
 * Native leases bound reconnects and fence configuration replacement, disable and publication withdrawal.
 */
export async function iotLivePost(request: Request): Promise<Response> {
  let slug = "unavailable";
  try {
    const configuration = readIotConfiguration(runtimeEnvironment(), "reader");
    if (!configuration) return privateJson({ state: "unavailable", slug }, 503);
    const url = new URL(request.url),
      timestamp = request.headers.get("x-stratum-iot-timestamp") ?? "";
    const signature = request.headers.get("x-stratum-iot-signature") ?? "";
    if (
      request.method !== "POST" ||
      url.origin !== configuration.appOrigin ||
      url.pathname !== "/v1/iot-live" ||
      url.search ||
      request.headers.get("host") !== new URL(configuration.appOrigin).host ||
      request.headers.has("cookie") ||
      request.headers.has("origin") ||
      request.headers.has("authorization") ||
      request.headers.has("sec-fetch-site") ||
      request.headers.get("content-type") !== "application/json" ||
      !/^\d{13}$/.test(timestamp) ||
      Math.abs(Date.now() - Number(timestamp)) > 60000 ||
      !/^[a-f0-9]{64}$/.test(signature)
    )
      return privateJson({ state: "unavailable", slug }, 403);
    const body = await boundedBytes(request, 512, 3000);
    const expected = createHmac("sha256", Buffer.from(configuration.liveKey, "base64url"))
      .update(`${timestamp}\nPOST\n/v1/iot-live\n`)
      .update(body)
      .digest();
    if (
      !timingSafeEqual(expected, Buffer.from(signature, "hex")) ||
      Math.abs(Date.now() - Number(timestamp)) > 60000 ||
      request.signal.aborted
    )
      return privateJson({ state: "unavailable", slug }, 403);
    slug = z
      .strictObject({ slug: iotProjectSlug })
      .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body))).slug;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25000)]);
    const claim = await claimIotLive(configuration, slug, signal);
    if (claim.state !== "claimed") return privateJson(iotPublicReply.parse(claim));
    let sample = null;
    try {
      const connection = openIotConnection(
        claim.envelope,
        claim.id,
        claim.credentialVersion,
        configuration.envelopeKey,
      );
      sample = await readIotMqtt(connection, claim.dashboard, claim.previous, signal);
    } catch {
      /* A failed acquisition does not refresh or fabricate a sample. Native freshness still applies. */
    }
    return privateJson(
      iotPublicReply.parse(
        await recordIotLive(configuration, slug, claim.claimId, claim.version, sample, signal),
      ),
    );
  } catch {
    return privateJson({ state: "unavailable", slug }, 503);
  }
}
/** Unsupported methods are inert; HEAD has no body and never opens a broker connection. */
export function iotLiveMethodDenied(request: Request) {
  const response = privateJson({ state: "unavailable", slug: "unavailable" }, 405);
  response.headers.set("Allow", "POST");
  return request.method === "HEAD"
    ? new Response(null, { status: 405, headers: response.headers })
    : response;
}
