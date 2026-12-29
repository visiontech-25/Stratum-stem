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
import { readRightsConfiguration } from "./rights-configuration";
import { rightsReadCommand, rightsChangeCommand } from "./rights-contract";
import { readRights, changeRights } from "./rights-database";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyRightsStepUp } from "./staff-mfa";
import { privateHandleDigest } from "./staff-session-database";
import { requireStaffAttempt } from "./staff-abuse-control";
function configuration() {
  const config = readRightsConfiguration(runtimeEnvironment());
  if (!config) throw new RequestDenied(503);
  return config;
}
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
function path(request: NextRequest) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/rights" || url.search) throw new RequestDenied(400);
}
function cookie(request: NextRequest, name: string) {
  const raw = request.headers.get("cookie") ?? "",
    entries = raw.split(";");
  if (
    Buffer.byteLength(raw, "utf8") > 65536 ||
    entries.length > 128 ||
    entries.filter((value) => value.split("=", 1)[0].trim() === name).length > 1
  )
    throw new RequestDenied(400);
  return request.cookies.get(name)?.value;
}
/** Fixed CSRF preparation only; no Auth or customer request read on GET.
 * @param request Same-host request with no query; malformed/unavailable configuration denies generically.
 * @returns Private no-store prepared response and host-only HttpOnly cookie, or unavailable denial.
 */
export function rightsPrepare(request: NextRequest) {
  try {
    path(request);
    const config = configuration();
    requireHost(request, config.appOrigin);
    if (
      ![null, "same-origin", "none"].includes(request.headers.get("sec-fetch-site")) ||
      (request.headers.get("origin") !== null && request.headers.get("origin") !== config.appOrigin)
    )
      throw new RequestDenied(403);
    const name = staffCookieName(config, "csrf"),
      existing = cookie(request, name);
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
/** Explicit cofounder reads/own factors and exact fresh-TOTP rights commands, including native-owner page release; no arbitrary recipient/email/provider command.
 * @param request Fixed same-origin CSRF-bound form with exact read/change fields and bounded cookie/body.
 * @returns Strict private receipt; attempted verification/change ambiguity is unknown, never retried.
 */
export async function rightsPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    attempted = false,
    acknowledged: NextResponse | undefined;
  try {
    path(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "read", "command", "code", "factor_id"],
      65536,
    );
    requireCsrf(
      cookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (
      !["read", "factors", "change"].includes(form.action) ||
      (form.action !== "change" &&
        ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key)))
    )
      throw new RequestDenied(400);
    const read = rightsReadCommand.parse(JSON.parse(form.read ?? ""));
    const command =
      form.action === "change" ? rightsChangeCommand.parse(JSON.parse(form.command ?? "")) : null;
    if (
      (read.kind === "disclosures" ||
        command?.kind === "export_page" ||
        command?.kind === "release_page") &&
      (runtimeEnvironment().RIGHTS_DATA_PAGES_SQL_REVIEWED !== "true" ||
        runtimeEnvironment().RIGHTS_DATA_PAGES_REVIEWED !== "true" ||
        runtimeEnvironment().RIGHTS_CONTACT_PAYMENT_SQL_REVIEWED !== "true" ||
        runtimeEnvironment().RIGHTS_CONTACT_PAYMENT_REVIEWED !== "true")
    )
      throw new RequestDenied(503);
    if (
      (read.kind === "retention_history" ||
        command?.kind === "retention" ||
        command?.kind === "hold") &&
      runtimeEnvironment().RIGHTS_RETENTION_REVIEWED !== "true"
    )
      throw new RequestDenied(503);
    if (
      (read.kind === "redaction_target" ||
        read.kind === "redactions" ||
        command?.kind === "redact_support") &&
      runtimeEnvironment().RIGHTS_SUPPORT_REDACTION_REVIEWED !== "true"
    )
      throw new RequestDenied(503);
    if (
      (form.action !== "read" && (read.kind !== "record" || read.after !== null)) ||
      (command &&
        (read.kind !== "record" ||
          command.id !== read.id ||
          !/^\d{6}$/.test(form.code ?? "") ||
          !z.string().uuid().safeParse(form.factor_id).success))
    )
      throw new RequestDenied(400);
    const handle = cookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config, form.action === "read");
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const current = await readRights(config, identity, digest, read);
    requireStaffIdentityRequest(auth, identity, true);
    if (
      ![
        "queue",
        "record",
        "disclosures",
        "retention_history",
        "redaction_target",
        "redactions",
      ].includes(current.state)
    )
      throw new RequestDenied(403);
    if (form.action === "read") return auth.finish(json(current));
    if (
      current.state !== "record" ||
      current.status === "completed" ||
      current.status === "declined" ||
      (command && command.version !== current.version)
    )
      throw new RequestDenied(409);
    if (
      command?.kind === "correct" &&
      (runtimeEnvironment().RIGHTS_CORRECTION_REVIEWED !== "true" ||
        current.state !== "record" ||
        current.requestType !== "correction" ||
        current.status !== "reviewing" ||
        current.correctionProfile?.version !== command.profileVersion)
    )
      throw new RequestDenied(409);
    if (
      command?.kind === "release_page" &&
      (runtimeEnvironment().RIGHTS_ACCOUNT_RELEASE_REVIEWED !== "true" ||
        current.status !== "reviewing" ||
        !["access", "export"].includes(current.requestType))
    )
      throw new RequestDenied(409);
    if (
      command?.kind === "export_page" &&
      (current.status !== "reviewing" || !["access", "export"].includes(current.requestType))
    )
      throw new RequestDenied(409);
    if (
      (command?.kind === "retention" || command?.kind === "hold") &&
      (current.requestType !== "delete" ||
        current.status !== "reviewing" ||
        (current.privacyPolicy?.version ?? 0) !== command.policyVersion)
    )
      throw new RequestDenied(409);
    if (
      command?.kind === "redact_support" &&
      (current.requestType !== "delete" ||
        current.status !== "reviewing" ||
        current.privacyPolicy?.version !== command.policyVersion ||
        current.privacyPolicy.legalHold ||
        !current.privacyPolicy.retentionDueAt ||
        Date.parse(current.privacyPolicy.retentionDueAt) > Date.now())
    )
      throw new RequestDenied(409);
    await requireStaffAttempt(config, "mfa", identity.userId);
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!command) throw new RequestDenied(400);
    attempted = true;
    const proof = await verifyRightsStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeRights(config, proof, command);
    if (result.state === "exported") requireStaffIdentityRequest(auth, proof.identity, true);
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
/** Unsupported methods are inert; HEAD is bodyless with no Auth, SQL or cookie mutation. */
export function rightsMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: {
      Allow: "GET, POST",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    },
  });
}
