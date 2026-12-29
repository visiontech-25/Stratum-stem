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
import { readAuditRuntimeConfiguration } from "./audit-runtime-configuration";
import { auditRequest } from "./audit-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { readAudit } from "./audit-database";

function configuration() {
  const config = readAuditRuntimeConfiguration(runtimeEnvironment());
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
    "X-Content-Type-Options": "nosniff",
  }))
    response.headers.set(name, value);
  return response;
}
function uniqueCookie(request: NextRequest, name: string) {
  if (
    (request.headers.get("cookie") ?? "")
      .split(";")
      .filter((entry) => entry.includes("=") && entry.slice(0, entry.indexOf("=")).trim() === name)
      .length > 1
  )
    throw new RequestDenied(400);
  return request.cookies.get(name)?.value;
}
function fixedPath(request: NextRequest) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/audit" || url.search) throw new RequestDenied(400);
}
/** Signed same-origin CSRF preparation only; no Auth, audit read or mutation on GET. */
export function auditPrepare(request: NextRequest) {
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
      throw new RequestDenied(403);
    const name = staffCookieName(config, "csrf"),
      existing = uniqueCookie(request, name);
    const csrf =
      existing && validCsrfToken(existing, config.csrfSecret)
        ? existing
        : newCsrfToken(config.csrfSecret);
    const response = json({ state: "prepared", csrf });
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
/** Explicit redacted event or customer/storage read with read-only Auth and native cofounder admission.
 * @param request Same-origin, CSRF-protected fixed command; malformed/unauthorised requests receive generic denial.
 * @returns Only the selected validated projection; never publishes Auth cookies or account identities.
 */
export async function auditPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined;
  try {
    fixedPath(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(request, ["csrf", "command"], 4096);
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    const command = auditRequest.parse(JSON.parse(form.command ?? ""));
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config, true);
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const reply = await readAudit(config, identity, digest, command);
    requireStaffIdentityRequest(auth, identity, true);
    return json(
      reply,
      reply.state === "listed" ||
        reply.state === "overview" ||
        reply.state === "health" ||
        reply.state === "visits"
        ? 200
        : reply.state === "visits_unavailable"
          ? 503
          : 403,
    );
  } catch (error) {
    return json({ state: "denied" }, error instanceof RequestDenied ? error.status : 400);
  } finally {
    auth?.close();
  }
}
/** Inert unsupported methods; no Auth/provider/SQL side effects and HEAD has no body. */
export function auditMethodDenied(request: NextRequest) {
  const response = json({ state: "denied" }, 405);
  response.headers.set("Allow", "GET, POST");
  return request.method === "HEAD"
    ? new NextResponse(null, { status: 405, headers: response.headers })
    : response;
}
