import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { revalidatePath, revalidateTag } from "next/cache";
import { readFoundationConfiguration } from "./configuration";
import {
  accountBodyBytes,
  AccountRequestDenied,
  requireAccountHost,
} from "./account-request-security";
import {
  publicRevalidationCommand,
  publicRevalidationReceipt,
} from "./public-revalidation-contract";

const secret = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);
const rateUrl = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname.endsWith(".upstash.io") &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    );
  });
const budgetReply = z.strictObject({ result: z.union([z.literal(0), z.literal(1)]) });
// Only public marketing destinations. The contact widget's root-layout reader is request-only/no-store.
const paths = {
  courses: ["/", "/academy", "/academy/classes", "/demo"],
  plans: ["/", "/academy", "/academy/plans", "/academy/book"],
  portfolio: ["/", "/studio", "/studio/portfolio", "/demo"],
  settings: [
    "/",
    "/contact",
    "/services",
    "/studio",
    "/studio/portfolio",
    "/academy",
    "/academy/book",
    "/workshop-visit",
    "/demo",
  ],
  team: ["/", "/team"],
  faqs: ["/", "/academy", "/studio"],
} as const;
// Rate-limit every authenticated delivery, including repeats; no exactly-once assumption for safe cache operations.
const budgetScript = `local minute=redis.call('INCR',KEYS[1]); if minute==1 then redis.call('EXPIRE',KEYS[1],60) end
local day=redis.call('INCR',KEYS[2]); if day==1 then redis.call('EXPIRE',KEYS[2],86400) end
if minute>30 or day>1000 then return 0 end return 1`;
function json(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "CDN-Cache-Control": "no-store",
      "Netlify-CDN-Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
/** Fixed secret-authorized public cache invalidation endpoint; no database/deploy/Auth authority.
 * @param request POST /api/revalidate, unique fixed tags body, header-only narrow secret and event/attempt UUIDs.
 * @returns Exact invalidation-request receipt after all framework calls; no claim that visitors refreshed.
 * @remarks Native adapter semantics/Free quotas/withdrawal bounds require review. Safe explicit repeat deliveries
 * are allowed and counted. No caller-selected path, URL, secret in body/query, cookies or automatic retry.
 */
export async function publicRevalidationPost(request: Request): Promise<Response> {
  let attempted = false;
  try {
    const env = runtimeEnvironment();
    if (
      [
        "PUBLIC_CACHE_INVALIDATION_REVIEWED",
        "PUBLIC_CACHE_ADAPTER_REVIEWED",
        "PUBLIC_CACHE_ABUSE_REVIEWED",
        "PUBLIC_CACHE_FREE_BUDGET_REVIEWED",
      ].some((key) => env[key] !== "true")
    )
      throw new AccountRequestDenied(503);
    if (
      Object.entries(env).some(
        ([key, value]) =>
          value &&
          /DATABASE_URL|SERVICE_ROLE|SUPABASE_SECRET|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK_SECRET|RESEND_API|SMTP|MQTT_PUBLISH/i.test(
            key,
          ),
      )
    )
      throw new AccountRequestDenied(503);
    const foundation = readFoundationConfiguration(env);
    if (foundation.state !== "configured") throw new AccountRequestDenied(503);
    const url = new URL(request.url);
    requireAccountHost(request, foundation.appOrigin);
    if (
      url.pathname !== "/api/revalidate" ||
      url.search ||
      request.method !== "POST" ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      request.headers.has("authorization") ||
      request.headers.get("content-type") !== "application/json" ||
      request.headers.has("origin") ||
      request.headers.has("sec-fetch-site")
    )
      throw new AccountRequestDenied(403);
    const expected = secret.parse(env.PUBLIC_REVALIDATE_SECRET),
      supplied = request.headers.get("x-revalidate-secret") ?? "";
    if (
      !secret.safeParse(supplied).success ||
      supplied.length !== expected.length ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
    )
      throw new AccountRequestDenied(403);
    const eventId = z.string().uuid().parse(request.headers.get("x-revalidation-event")),
      attemptId = z.string().uuid().parse(request.headers.get("x-revalidation-attempt"));
    const declared = request.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 512))
      throw new AccountRequestDenied(413);
    const command = publicRevalidationCommand.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await accountBodyBytes(request.body, 512, 3000, 400, request.signal),
        ),
      ),
    );
    const budgetUrl = rateUrl.parse(env.PUBLIC_REVALIDATE_RATE_LIMIT_REST_URL),
      token = z
        .string()
        .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
        .parse(env.PUBLIC_REVALIDATE_RATE_LIMIT_REST_TOKEN);
    const deadline = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
    const response = await fetch(budgetUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: deadline,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify([
        "EVAL",
        budgetScript,
        "2",
        "{stratum-public-revalidate}:minute",
        "{stratum-public-revalidate}:day",
      ]),
    });
    if (response.status !== 200) throw new AccountRequestDenied(503);
    const budget = budgetReply.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await accountBodyBytes(response.body, 2048, 2500, 503, deadline),
        ),
      ),
    );
    if (deadline.aborted) throw new AccountRequestDenied(503);
    if (budget.result !== 1) throw new AccountRequestDenied(429);
    if (request.signal.aborted) throw new AccountRequestDenied(503);
    attempted = true;
    for (const tag of command.tags) revalidateTag(tag, { expire: 0 });
    const targets = new Set(command.tags.flatMap((tag) => [...paths[tag]]));
    for (const path of targets) revalidatePath(path);
    if (command.tags.includes("plans")) revalidatePath("/academy/plans/[publicId]", "page");
    if (command.tags.includes("courses")) revalidatePath("/academy/classes/[slug]", "page");
    if (command.tags.includes("portfolio")) revalidatePath("/studio/portfolio/[slug]", "page");
    if (command.tags.includes("settings")) revalidatePath("/services/[slug]", "page");
    // Root layout is not invalidated: it would touch account/Auth pages. These readers already use no-store.
    return json(
      publicRevalidationReceipt.parse({
        state: "invalidation_requested",
        eventId,
        attemptId,
        tags: command.tags,
      }),
    );
  } catch (error) {
    return json(
      { state: attempted ? "unknown" : "denied" },
      attempted ? 503 : error instanceof AccountRequestDenied ? error.status : 400,
    );
  }
}
/** Inert unsupported methods; HEAD is empty and no configuration/provider/cache work occurs. */
export function publicRevalidationMethodDenied(request: Request) {
  const response = json({ state: "denied" }, 405);
  response.headers.set("Allow", "POST");
  return request.method === "HEAD"
    ? new Response(null, { status: 405, headers: response.headers })
    : response;
}
