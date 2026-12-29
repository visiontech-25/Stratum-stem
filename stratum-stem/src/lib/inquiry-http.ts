import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHash, createHmac } from "node:crypto";
import { isIP } from "node:net";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { publicInquiryConfiguration } from "./inquiry-configuration";
import { publicInquirySubmission, publicInquiryReply } from "./inquiry-contract";
import {
  AccountRequestDenied,
  requireAccountHost,
  requireAccountPost,
  newAccountCsrf,
  validAccountCsrf,
  requireAccountCsrf,
  boundedAccountForm,
  accountBodyBytes,
} from "./account-request-security";
import { validateAccountCaptcha } from "./account-captcha-validation";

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
      "Cache-Control": "private, no-store, max-age=0",
      "CDN-Cache-Control": "no-store",
      "Netlify-CDN-Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  });
}
function configuration() {
  const config = publicInquiryConfiguration(runtimeEnvironment());
  if (!config) throw new AccountRequestDenied(503);
  return config;
}
function csrfName(config: ReturnType<typeof configuration>) {
  return config.secureCookies ? "__Host-inquiry-csrf" : "inquiry-csrf";
}
function cookie(request: NextRequest, name: string) {
  const raw = request.headers.get("cookie") ?? "",
    entries = raw.split(";");
  if (
    Buffer.byteLength(raw, "utf8") > 65536 ||
    entries.length > 128 ||
    entries.filter((part) => part.split("=", 1)[0].trim() === name).length > 1
  )
    throw new AccountRequestDenied(400);
  return request.cookies.get(name)?.value;
}
function path(request: Request) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/inquiries" || url.search) throw new AccountRequestDenied(400);
}

/** CSRF/CAPTCHA preparation only; no anonymous inquiry, confirmation or provider mutation on GET. */
export function publicInquiryPrepare(request: NextRequest) {
  try {
    path(request);
    const config = configuration();
    requireAccountHost(request, config.appOrigin);
    if (
      ![null, "none", "same-origin"].includes(request.headers.get("sec-fetch-site")) ||
      (request.headers.get("origin") !== null && request.headers.get("origin") !== config.appOrigin)
    )
      throw new AccountRequestDenied();
    const name = csrfName(config),
      existing = cookie(request, name);
    const csrf =
      existing && validAccountCsrf(existing, config.csrfSecret)
        ? existing
        : newAccountCsrf(config.csrfSecret);
    const binding = createHmac("sha256", config.csrfSecret)
      .update(`inquiry-captcha-v1:${csrf}`)
      .digest("hex");
    const response = json({ state: "prepared", csrf, binding, siteKey: config.siteKey });
    response.cookies.set(name, csrf, {
      path: "/",
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: "lax",
      maxAge: 1800,
    });
    return response;
  } catch {
    return json({ state: "denied" }, 503);
  }
}

/** Bounded same-origin account-free intake/explicit contact confirmation, never private history or mail relay.
 * @returns Only durable nonauthorizing receipt/confirmation or denial/unknown. A forwarded lost mutation is not retried.
 * @remarks Purpose-bound CAPTCHA plus durable global/network/contact budgets precede the fixed admin function.
 */
export async function publicInquiryPost(request: NextRequest) {
  let attempted = false;
  try {
    path(request);
    const config = configuration();
    requireAccountPost(request, config.appOrigin);
    const form = await boundedAccountForm(
      request,
      [
        "csrf",
        "action",
        "source",
        "submissionKey",
        "email",
        "name",
        "interest",
        "message",
        "website",
        "captcha",
        "token",
      ],
      65536,
    );
    requireAccountCsrf(cookie(request, csrfName(config)), form.csrf ?? "", config.csrfSecret);
    if (form.website !== "" || !["submit", "confirm"].includes(form.action))
      throw new AccountRequestDenied(400);
    const sourceKeys = ["source", "submissionKey", "email", "name", "interest", "message"];
    if (
      (form.action === "submit" && Object.hasOwn(form, "token")) ||
      (form.action === "confirm" && sourceKeys.some((key) => Object.hasOwn(form, key)))
    )
      throw new AccountRequestDenied(400);
    const submission =
      form.action === "submit"
        ? publicInquirySubmission.parse({
            source: form.source,
            submissionKey: form.submissionKey,
            email: form.email,
            name: form.name,
            interest: form.interest,
            message: form.message,
          })
        : null;
    const token =
      form.action === "confirm"
        ? z
            .string()
            .regex(/^[A-Za-z0-9_-]{43}$/)
            .parse(form.token)
        : null;
    const network = request.headers.get(config.networkHeader) ?? "";
    if (!isIP(network) || network.length > 45) throw new AccountRequestDenied();
    const digest = (purpose: string, value: string) =>
      createHmac("sha256", config.csrfSecret)
        .update(`public-inquiry-budget-v1:${purpose}:${value}`)
        .digest("hex");
    const tag = "{stratum-public-inquiries}";
    const budget = await fetch(config.rateLimitUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(3000)]),
      headers: {
        Authorization: `Bearer ${config.rateLimitToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        "EVAL",
        budgetScript,
        "3",
        `${tag}:global`,
        `${tag}:network:${digest("network", network)}`,
        `${tag}:contact:${digest("contact", submission ? submission.email.toLowerCase() : token!)}`,
        "60",
        "60",
        "5",
        "300",
        "3",
        "3600",
      ]),
    });
    const budgetResult = z
      .strictObject({ result: z.union([z.literal(0), z.literal(1)]) })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await accountBodyBytes(budget.body, 2048, 3000, 503, request.signal),
          ),
        ),
      );
    if (!budget.ok) throw new AccountRequestDenied(503);
    if (budgetResult.result !== 1) throw new AccountRequestDenied(429);
    const captcha = z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,2048}$/)
      .parse(form.captcha);
    const verification = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(4000)]),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        secret: config.turnstileSecret,
        response: captcha,
        remoteip: network,
      }),
    });
    if (!verification.ok) throw new AccountRequestDenied(503);
    validateAccountCaptcha(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await accountBodyBytes(verification.body, 4096, 3000, 503, request.signal),
        ),
      ),
      new URL(config.appOrigin).hostname,
      form.action === "submit" ? "inquiry_submit" : "inquiry_confirm",
      createHmac("sha256", config.csrfSecret)
        .update(`inquiry-captcha-v1:${form.csrf}`)
        .digest("hex"),
    );
    if (request.signal.aborted) throw new AccountRequestDenied(503);
    attempted = true;
    const response = await fetch(`${config.backendOrigin}/v1/inquiries`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(18000)]),
      headers: {
        "Content-Type": "application/json",
        Origin: config.appOrigin,
        "x-stratum-ingress": config.ingressKey,
        "x-stratum-network": network,
      },
      body: JSON.stringify(
        submission ?? {
          kind: "confirm",
          digest: createHash("sha256").update(token!).digest("hex"),
        },
      ),
    });
    const reply = publicInquiryReply.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await accountBodyBytes(response.body, 4096, 3000, 503, request.signal),
        ),
      ),
    );
    if (
      ((reply.state === "received" || reply.state === "confirmed") && response.status !== 200) ||
      (reply.state === "received" && !submission) ||
      (reply.state === "confirmed" && submission) ||
      (reply.state === "unknown" && response.status !== 503)
    )
      throw new Error("Invalid receipt.");
    return json(reply, reply.state === "unknown" ? 503 : reply.state === "denied" ? 409 : 200);
  } catch (error) {
    return json(
      { state: attempted ? "unknown" : "denied" },
      attempted ? 503 : error instanceof AccountRequestDenied ? error.status : 400,
    );
  }
}

/** Unsupported methods have no inquiry/Auth/provider effects. */
export function publicInquiryMethodDenied(request: Request) {
  const response =
    request.method === "HEAD"
      ? new NextResponse(null, { status: 405 })
      : json({ state: "denied" }, 405);
  response.headers.set("Allow", "GET, POST");
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
