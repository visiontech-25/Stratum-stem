import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  boundedForm,
  newCsrfToken,
  validCsrfToken,
  requireCsrf,
  requireHost,
  requireMutationOrigin,
  RequestDenied,
} from "./request-security";
import { readMemberConfiguration } from "./member-configuration";
import { memberCommand } from "./member-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyMemberStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { readMemberDirectory, changeMemberAccess } from "./member-database";
function configuration() {
  const config = readMemberConfiguration(runtimeEnvironment());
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
  if (url.pathname !== "/api/members" || url.search) throw new RequestDenied(400);
}
/** CSRF preparation only; GET never reads the private directory or changes access. */
export function memberPrepare(request: NextRequest) {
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
/** Current admitted cofounder fixed directory/factors/access changes; native owner/classification/version checks are mandatory.
 * @remarks Fresh own exact-command TOTP for every mutation, immediate target issuance revocation, no owner/self edits or invitations.
 * Unknown mutation suppresses Auth cookies and never retries. Read/factor requests cannot change access.
 */
export async function memberPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    attempted = false,
    acknowledged: NextResponse | undefined;
  try {
    fixedPath(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(request, [
      "csrf",
      "action",
      "after",
      "command",
      "code",
      "factor_id",
    ]);
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["directory", "factors", "change"].includes(form.action)) throw new RequestDenied(400);
    if (
      (form.action !== "change" &&
        ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))) ||
      (form.action !== "directory" && Object.hasOwn(form, "after"))
    )
      throw new RequestDenied(400);
    const after = form.after ? z.string().uuid().parse(form.after) : null;
    const command =
      form.action === "change" ? memberCommand.parse(JSON.parse(form.command ?? "")) : null;
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config);
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    // This preflight proves current directory authority only; exact target/version/classification is rechecked under the native mutation lock.
    const projection = await readMemberDirectory(config, identity, digest, after);
    requireStaffIdentityRequest(auth, identity, true);
    if (projection.state !== "directory") throw new RequestDenied(403);
    if (form.action === "directory") return auth.finish(json(projection));
    if (form.action === "factors") {
      await requireStaffAttempt(config, "mfa", identity.userId);
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!command || command.id === identity.userId) throw new RequestDenied(400);
    await requireStaffAttempt(config, "mfa", identity.userId);
    const proof = await verifyMemberStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    attempted = true;
    const result = await changeMemberAccess(config, proof, command);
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
      { state: attempted ? "unknown" : "denied" },
      attempted ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
    return auth ? auth.finish(response) : response;
  }
}
/** Unsupported methods are inert; HEAD is bodyless. */
export function memberMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
