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
import { readInvitationConfiguration } from "./invitation-configuration";
import { invitationCommand } from "./invitation-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyInvitationStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { readInvitations, changeInvitation } from "./invitation-database";
import { dispatchInvitation, invitationSendingConfigured } from "./invitation-delivery-dispatch";
function configuration() {
  const config = readInvitationConfiguration(runtimeEnvironment());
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
    entries.length > 128 ||
    Buffer.byteLength(request.headers.get("cookie") ?? "", "utf8") > 65536
  )
    throw new RequestDenied(400);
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
  if (url.pathname !== "/api/invitations" || url.search) throw new RequestDenied(400);
}
/** Signed CSRF preparation only; no invitation read, delivery or activation on GET. */
export function invitationPrepare(request: NextRequest) {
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
/** Fixed cofounder invitation pages/factors/create/rotate/revoke; intended UUID/email and owner-only founder authority are native checked.
 * @remarks Fresh exact-command own TOTP and server-sealed token only. Explicit delivery uses a separate isolated sender after native authorization;
 * recipient membership activation never occurs here.
 * Unknown write suppresses staged Auth cookies and never authorizes automatic retry.
 */
export async function invitationPost(request: NextRequest) {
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
    if (!["list", "factors", "change"].includes(form.action)) throw new RequestDenied(400);
    if (
      (form.action !== "change" &&
        ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))) ||
      (form.action !== "list" && Object.hasOwn(form, "after"))
    )
      throw new RequestDenied(400);
    const after = form.after ? z.string().uuid().parse(form.after) : null;
    const command =
      form.action === "change" ? invitationCommand.parse(JSON.parse(form.command ?? "")) : null;
    if (command?.kind === "deliver" && !invitationSendingConfigured(runtimeEnvironment()))
      throw new RequestDenied(503);
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config);
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const projection = await readInvitations(config, identity, digest, after);
    requireStaffIdentityRequest(auth, identity, true);
    if (projection.state !== "invitations") throw new RequestDenied(403);
    if (form.action === "list") return auth.finish(json(projection));
    if (form.action === "factors") {
      await requireStaffAttempt(config, "mfa", identity.userId);
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (
      !command ||
      (command.kind === "create" && command.fields.intendedUserId === identity.userId)
    )
      throw new RequestDenied(400);
    await requireStaffAttempt(config, "mfa", identity.userId);
    const proof = await verifyInvitationStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    attempted = true;
    const result = await changeInvitation(config, proof, command);
    if (result.state === "unknown") auth.suppressAuthCookiePublication();
    acknowledged = json(
      result,
      result.state === "unknown" ? 503 : result.state === "denied" ? 409 : 200,
    );
    if (command.kind === "deliver" && result.state === "committed") {
      const deliveryEvidence = await dispatchInvitation(
        result.invitation.id,
        result.invitation.version,
        request,
      );
      if (deliveryEvidence.state === "unknown") auth.suppressAuthCookiePublication();
      acknowledged = json({ ...result, deliveryEvidence });
    }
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
export function invitationMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
