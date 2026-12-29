import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import { readFoundationConfiguration } from "./configuration";
import { iotProjectSlug, iotPublicReply } from "./iot-public-contract";
import { accountBodyBytes } from "./account-request-security";

const budgetScript = `local denied=false
for i=1,#KEYS do
local count=redis.call('INCR',KEYS[i])
if count==1 then redis.call('EXPIRE',KEYS[i],tonumber(ARGV[i*2])) end
if count>tonumber(ARGV[i*2-1]) then denied=true end
end
if denied then return 0 end
return 1`;
function reply(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "CDN-Cache-Control": "no-store",
      "Netlify-CDN-Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
/** Thin public reader: same-origin request, coarse abuse budgets, signed fixed admin ingress and strict public receipt.
 * @param request GET /api/iot/{slug}, no query. No browser cookie, IP or broker setting is forwarded to admin.
 * @param slug Canonical published project slug from route parameters.
 * @returns Current public measurement or honest waiting/offline/unavailable. No database or MQTT credential is present here.
 */
export async function publicIotRead(request: Request, slug: string): Promise<Response> {
  let selected = "unavailable";
  try {
    selected = iotProjectSlug.parse(slug);
    if (
      runtimeEnvironment().IOT_PUBLIC_READ_REVIEWED !== "true" ||
      runtimeEnvironment().IOT_PUBLIC_ABUSE_REVIEWED !== "true"
    )
      return reply({ state: "unavailable", slug: selected }, 503);
    const foundation = readFoundationConfiguration(runtimeEnvironment());
    if (foundation.state !== "configured")
      return reply({ state: "unavailable", slug: selected }, 503);
    const url = new URL(request.url),
      site = request.headers.get("sec-fetch-site"),
      origin = request.headers.get("origin");
    if (
      request.method !== "GET" ||
      url.origin !== foundation.appOrigin ||
      request.headers.get("host") !== new URL(foundation.appOrigin).host ||
      url.pathname !== `/api/iot/${selected}` ||
      url.search ||
      site !== "same-origin" ||
      (origin !== null && origin !== foundation.appOrigin) ||
      request.headers.has("authorization")
    )
      return reply({ state: "unavailable", slug: selected }, 403);
    const key = process.env.IOT_LIVE_KEY ?? "",
      backend = new URL(process.env.IOT_BACKEND_ORIGIN ?? "");
    const rate = new URL(process.env.IOT_RATE_LIMIT_REST_URL ?? ""),
      token = process.env.IOT_RATE_LIMIT_REST_TOKEN ?? "";
    if (
      !/^[A-Za-z0-9_-]{43}$/.test(key) ||
      Buffer.from(key, "base64url").toString("base64url") !== key ||
      backend.protocol !== "https:" ||
      backend.username ||
      backend.password ||
      backend.pathname !== "/" ||
      backend.search ||
      backend.hash ||
      backend.port ||
      rate.protocol !== "https:" ||
      !rate.hostname.endsWith(".upstash.io") ||
      rate.username ||
      rate.password ||
      rate.pathname !== "/" ||
      rate.search ||
      rate.hash ||
      rate.port ||
      token.length < 20 ||
      token.length > 4096 ||
      /[^A-Za-z0-9_=-]/.test(token)
    )
      throw new Error("IoT runtime unavailable.");
    const network = request.headers.get("x-nf-client-connection-ip") ?? "";
    if (!isIP(network)) return reply({ state: "unavailable", slug: selected }, 403);
    const networkDigest = createHmac("sha256", Buffer.from(key, "base64url"))
      .update(`iot-network:${Math.floor(Date.now() / 3600000)}:${network}`)
      .digest("hex");
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(28000)]);
    const budget = await fetch(rate, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify([
        "EVAL",
        budgetScript,
        "2",
        "{stratum-iot}:global",
        `{stratum-iot}:network:${networkDigest}`,
        "120",
        "60",
        "20",
        "60",
      ]),
    });
    const budgetReply = z
      .strictObject({ result: z.union([z.literal(0), z.literal(1)]) })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await accountBodyBytes(budget.body, 2048, 3000, 503, signal),
          ),
        ),
      );
    if (!budget.ok || budgetReply.result !== 1)
      return reply({ state: "unavailable", slug: selected }, budget.ok ? 429 : 503);
    const timestamp = String(Date.now()),
      body = JSON.stringify({ slug: selected });
    const signature = createHmac("sha256", Buffer.from(key, "base64url"))
      .update(`${timestamp}\nPOST\n/v1/iot-live\n${body}`)
      .digest("hex");
    const response = await fetch(`${backend.origin}/v1/iot-live`, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-stratum-iot-timestamp": timestamp,
        "x-stratum-iot-signature": signature,
      },
      body,
    });
    const data = iotPublicReply.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await accountBodyBytes(response.body, 16384, 3000, 503, signal),
        ),
      ),
    );
    if (response.status !== 200 || data.slug !== selected)
      throw new Error("IoT response unavailable.");
    return reply(data);
  } catch {
    return reply({ state: "unavailable", slug: selected }, 503);
  }
}
/** Unsupported methods never forward or consume an acquisition budget; HEAD has no response body. */
export function publicIotMethodDenied(request: Request) {
  const response = reply({ state: "unavailable", slug: "unavailable" }, 405);
  response.headers.set("Allow", "GET");
  return request.method === "HEAD"
    ? new Response(null, { status: 405, headers: response.headers })
    : response;
}
