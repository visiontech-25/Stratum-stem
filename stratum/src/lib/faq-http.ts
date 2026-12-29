import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { NextRequest, NextResponse } from "next/server";
import {
  boundedForm,
  newCsrfToken,
  validCsrfToken,
  requireCsrf,
  requireHost,
  requireMutationOrigin,
  RequestDenied,
} from "./request-security";
import { readFaqRuntimeConfiguration } from "./faq-runtime-configuration";
import { faqCommand, faqReadCommand } from "./faq-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyFaqStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { changeFaq, listFaqs, readFaqHistory } from "./faq-database";

function configuration() {
  const config = readFaqRuntimeConfiguration(runtimeEnvironment());
  if (!config) throw new RequestDenied(503);
  return config;
}
function json(body: object, status = 200) {
  const response = NextResponse.json(body, { status });
  for (const [name, value] of Object.entries({
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Netlify-CDN-Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  }))
    response.headers.set(name, value);
  return response;
}
function uniqueCookie(request: NextRequest, name: string) {
  const entries = (request.headers.get("cookie") ?? "").split(";");
  if (
    entries.filter(
      (entry) => entry.includes("=") && entry.slice(0, entry.indexOf("=")).trim() === name,
    ).length > 1
  )
    throw new RequestDenied(400);
  return request.cookies.get(name)?.value;
}
function fixedPath(request: NextRequest) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/faqs" || url.search) throw new RequestDenied(400);
}

/** Host-only signed CSRF preparation; GET never reads private FAQs or publishes records. */
export function faqPrepare(request: NextRequest) {
  try {
    fixedPath(request);
    const config = configuration();
    requireHost(request, config.appOrigin);
    const site = request.headers.get("sec-fetch-site"),
      origin = request.headers.get("origin");
    if (
      (site !== null && site !== "same-origin" && site !== "none") ||
      (origin !== null && origin !== config.appOrigin)
    )
      throw new RequestDenied();
    const name = staffCookieName(config, "csrf"),
      existing = uniqueCookie(request, name);
    const csrf =
      existing && validCsrfToken(existing, config.csrfSecret)
        ? existing
        : newCsrfToken(config.csrfSecret);
    const reply = json({ state: "prepared", csrf });
    reply.cookies.set(name, csrf, {
      path: "/",
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: "lax",
      maxAge: 1800,
    });
    return reply;
  } catch {
    return json({ state: "denied" }, 503);
  }
}

/** Fixed FAQ catalogue/history/factor/change requests with native section/AAL2 admission and exact-command own TOTP.
 * @remarks History is separately reviewed; content-only revert creates a new draft, never restores approval
 * or changes the public snapshot. No arbitrary content, customer lookup or testimonial feed. Native checks
 * run again under locks. Acknowledged replies survive finishing failure; unknown writes are not retried.
 */
export async function faqPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined, acknowledged: NextResponse | undefined;
  let mutationDispatched = false;
  try {
    fixedPath(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "read", "command", "code", "factor_id"],
      131072,
    );
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["list", "history", "factors", "change"].includes(form.action))
      throw new RequestDenied(400);
    if (
      form.action !== "change" &&
      ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))
    )
      throw new RequestDenied(400);
    if (form.action !== "history" && Object.hasOwn(form, "read")) throw new RequestDenied(400);
    const read =
      form.action === "history" ? faqReadCommand.parse(JSON.parse(form.read ?? "")) : null;
    if (read && read.kind !== "history") throw new RequestDenied(400);
    const command =
      form.action === "change" ? faqCommand.parse(JSON.parse(form.command ?? "")) : null;
    if (
      (read || command?.kind === "revert") &&
      runtimeEnvironment().FAQ_HISTORY_REVERT_REVIEWED !== "true"
    )
      throw new RequestDenied(503);
    if (command && Buffer.byteLength(JSON.stringify(command), "utf8") > 16000)
      throw new RequestDenied(400);
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(
      request,
      config,
      form.action === "list" || form.action === "history",
    );
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    if (read?.kind === "history") {
      const history = await readFaqHistory(config, identity, digest, read);
      requireStaffIdentityRequest(auth, identity, true);
      if (history.state !== "history") throw new RequestDenied(403);
      return auth.finish(json(history));
    }
    const projection = await listFaqs(config, identity, digest);
    requireStaffIdentityRequest(auth, identity, true);
    if (projection.state !== "listed") throw new RequestDenied(403);
    if (form.action === "list") return auth.finish(json(projection));
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!command || !/^\d{6}$/.test(form.code ?? "")) throw new RequestDenied(400);
    const current = projection.records.find((record) => record.id === command.id);
    if (
      current
        ? current.version !== command.version
        : command.kind !== "save" || command.version !== 0
    )
      throw new RequestDenied(409);
    await requireStaffAttempt(config, "mfa", identity.userId);
    mutationDispatched = true;
    const proof = await verifyFaqStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeFaq(config, proof, command);
    if (result.state === "unknown") auth.suppressAuthCookiePublication();
    acknowledged = json(
      result,
      result.state === "unknown" ? 503 : result.state === "denied" ? 409 : 200,
    );
    return auth.finish(acknowledged);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (acknowledged) return acknowledged;
    const response = json(
      { state: mutationDispatched ? "unknown" : "denied" },
      mutationDispatched ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
    return auth ? auth.finish(response) : response;
  }
}

/** Inert unsupported methods, including an empty HEAD; no Auth/SQL preparation or side effects. */
export function faqMethodDenied(request: NextRequest) {
  const response =
    request.method === "HEAD"
      ? new NextResponse(null, { status: 405 })
      : json({ state: "denied" }, 405);
  response.headers.set("Allow", "GET, POST");
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
