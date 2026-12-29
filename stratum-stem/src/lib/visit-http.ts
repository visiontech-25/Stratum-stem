import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { publicVisitConfiguration } from "./visit-configuration";
import { visitEvent, visitReceipt } from "./visit-contract";
import {
  accountBodyBytes,
  AccountRequestDenied,
  requireAccountPost,
} from "./account-request-security";

const budgetScript = `local denied=false
for i=1,#KEYS do
local count=redis.call('INCR',KEYS[i])
if count==1 then redis.call('EXPIRE',KEYS[i],tonumber(ARGV[i*2])) end
if count>tonumber(ARGV[i*2-1]) then denied=true end
end
if denied then return 0 end
return 1`;
function json(body: object, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "CDN-Cache-Control": "no-store",
      "Netlify-CDN-Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  });
}

/** Optional same-origin consented ingestion; no CAPTCHA/user login is needed for descriptive anonymous aggregates.
 * @param request Exact POST /api/visits, JSON≤2 KiB, current privacy digest and explicit purpose-specific opt-in header.
 * @returns Minimal native receipt, denial or unknown. Does not forward cookies, IP, query, referrer or user identifiers.
 * @remarks Raw ingress IP is used only for a rotating hourly HMAC abuse budget with a five-minute TTL; never analytics.
 */
export async function publicVisitPost(request: NextRequest): Promise<NextResponse> {
  let attempted = false;
  try {
    const config = publicVisitConfiguration(runtimeEnvironment());
    if (!config) return json({ state: "unavailable" }, 503);
    const url = new URL(request.url);
    requireAccountPost(request, config.appOrigin);
    if (
      url.pathname !== "/api/visits" ||
      url.search ||
      request.headers.get("content-type") !== "application/json" ||
      request.headers.get("x-stratum-analytics-consent") !== config.privacyDigest ||
      request.headers.get("sec-gpc") === "1" ||
      request.headers.get("dnt") === "1" ||
      request.headers.has("authorization")
    )
      throw new AccountRequestDenied();
    if ((request.headers.get("cookie") ?? "").length > 65536) throw new AccountRequestDenied(400);
    const event = visitEvent.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await accountBodyBytes(request.body, 2048, 3000, 400, request.signal),
        ),
      ),
    );
    if (
      event.privacyDigest !== config.privacyDigest ||
      Math.abs(Date.now() - Date.parse(event.occurredAt)) > 600000
    )
      throw new AccountRequestDenied(400);
    const network = request.headers.get(config.networkHeader) ?? "";
    if (!isIP(network) || network.length > 45) throw new AccountRequestDenied();
    // Cookie-name presence is a spoofable description, never authentication. Values are never projected or transmitted.
    const authName = "__Host-stratum-account-auth";
    event.classification = request.cookies
      .getAll()
      .some(
        (cookie) =>
          cookie.name === authName ||
          cookie.name.startsWith(`${authName}.`) ||
          cookie.name.startsWith(`${authName}-`),
      )
      ? "signed_in"
      : "anonymous";
    const hour = Math.floor(Date.now() / 3600000);
    const networkDigest = createHmac("sha256", Buffer.from(config.hmacKey, "base64url"))
      .update(`visit-abuse-v1:${hour}:${network}`)
      .digest("hex");
    const tag = "{stratum-visits}";
    const budget = await fetch(config.rateLimitUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(3000)]),
      headers: {
        Authorization: `Bearer ${config.rateLimitToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "EVAL",
        budgetScript,
        "2",
        `${tag}:global`,
        `${tag}:network:${networkDigest}`,
        "120",
        "60",
        "30",
        "300",
      ]),
    });
    const allowed = z
      .strictObject({ result: z.union([z.literal(0), z.literal(1)]) })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await accountBodyBytes(budget.body, 2048, 3000, 503, request.signal),
          ),
        ),
      );
    if (!budget.ok) throw new AccountRequestDenied(503);
    if (allowed.result !== 1) throw new AccountRequestDenied(429);
    const payload = JSON.stringify(event),
      timestamp = String(Date.now());
    const signature = createHmac("sha256", Buffer.from(config.hmacKey, "base64url"))
      .update(`${timestamp}\nPOST\n/v1/visits\n${payload}`)
      .digest("hex");
    if (request.signal.aborted) throw new AccountRequestDenied(503);
    attempted = true;
    const response = await fetch(`${config.backendOrigin}/v1/visits`, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(18000)]),
      headers: {
        "Content-Type": "application/json",
        "x-stratum-visits-timestamp": timestamp,
        "x-stratum-visits-signature": signature,
      },
      body: payload,
    });
    const reply = visitReceipt.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await accountBodyBytes(response.body, 2048, 3000, 503, request.signal),
        ),
      ),
    );
    if (response.status !== 200 || reply.eventId !== event.eventId)
      throw new Error("Visit receipt unavailable.");
    return json(reply);
  } catch (error) {
    return json(
      { state: attempted ? "unknown" : "denied" },
      attempted ? 503 : error instanceof AccountRequestDenied ? error.status : 400,
    );
  }
}

/** Every unsupported method is inert; HEAD has no body and GET never sets a cookie or records a visit. */
export function publicVisitMethodDenied(request: Request): NextResponse {
  const response = json({ state: "denied" }, 405);
  response.headers.set("Allow", "POST");
  return request.method === "HEAD"
    ? new NextResponse(null, { status: 405, headers: response.headers })
    : response;
}
