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
import { readStaffReconciliationConfiguration } from "./staff-reconciliation-configuration";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import {
  verifyStaffIdentity,
  requireStaffIdentityRequest,
  requestPreAdmissionAuthRevocation,
} from "./staff-live-identity";
import { requireStaffAttempt } from "./staff-abuse-control";
import {
  readOwnStaffReconciliation,
  revokeOwnStaffReconciliation,
} from "./staff-reconciliation-database";

function configuration() {
  const config = readStaffReconciliationConfiguration(runtimeEnvironment());
  if (!config) throw new RequestDenied(503);
  return config;
}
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
  if (url.pathname !== "/api/staff-reconciliation" || url.search) throw new RequestDenied(400);
}
/** Signed host-only CSRF preparation, with no Auth/session data read or cookie cleanup on GET. */
export function staffReconciliationPrepare(request: NextRequest) {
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

/** Own current-session read/revoke at signed/live AAL1/AAL2 even with a stale private handle; no operational access is granted.
 * @remarks Native durable revocation must commit before private-cookie removal/provider local sign-out.
 * Native unknown retains cookies and locks browser writes. Provider acknowledgement is reported separately; UUID/membership/history stay unchanged.
 * Missing/expired credentials and lost MFA require the separate supported same-UUID operator recovery process, never a reset endpoint here.
 */
export async function staffReconciliationPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    mutationAttempted = false,
    acknowledged: NextResponse | undefined;
  try {
    fixedPath(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(request, ["csrf", "action"]);
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["read", "revoke"].includes(form.action)) throw new RequestDenied(400);
    await requireStaffAttempt(config, "session", form.csrf);
    auth = createStaffAuthRequest(request, config);
    const identity = await verifyStaffIdentity(auth);
    await requireStaffAttempt(config, "session", identity.userId);
    const boundary = await readOwnStaffReconciliation(config, identity);
    requireStaffIdentityRequest(auth, identity);
    if (boundary.state !== "boundary" || form.action === "read")
      return auth.finish(json(boundary, boundary.state === "boundary" ? 200 : 403));
    mutationAttempted = true;
    const result = await revokeOwnStaffReconciliation(config, identity);
    if (result.state !== "revoked") {
      if (result.state === "unknown") auth.suppressAuthCookiePublication();
      return auth.finish(json(result, result.state === "unknown" ? 503 : 409));
    }
    // First preserve durable private acknowledgement, even if Auth/cookie finishing is unconfirmed.
    acknowledged = json({ state: "revoked", privateRevoked: true, providerAcknowledged: false });
    for (const suffix of ["session", "oauth", "oauth-handoff"])
      acknowledged.cookies.set(staffCookieName(config, suffix), "", {
        path: "/",
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: "lax",
        maxAge: 0,
      });
    let providerAcknowledged = false;
    try {
      providerAcknowledged = (await requestPreAdmissionAuthRevocation(auth, identity)).acknowledged;
    } catch {
      /* Native denial is committed; Auth success is never inferred from cookie expiry or an error. */
    }
    if (providerAcknowledged) auth.clearAuthCookies();
    const response = json({ state: "revoked", privateRevoked: true, providerAcknowledged });
    for (const suffix of ["session", "oauth", "oauth-handoff"])
      response.cookies.set(staffCookieName(config, suffix), "", {
        path: "/",
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: "lax",
        maxAge: 0,
      });
    acknowledged = response;
    return auth.finish(response);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (acknowledged) return acknowledged;
    const response = json(
      { state: mutationAttempted ? "unknown" : "denied" },
      mutationAttempted ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
    return auth ? auth.finish(response) : response;
  }
}
/** Inert unsupported methods, including bodyless HEAD. */
export function staffReconciliationMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
