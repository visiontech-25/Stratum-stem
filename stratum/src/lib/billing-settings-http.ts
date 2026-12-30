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
import { readBillingRuntimeConfiguration } from "./billing-runtime-configuration";
import { billingSettingsCommand } from "./billing-settings-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyBillingSettingsStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import {
  readBillingSettings,
  changeBillingSettings,
  billingSettingsCanChange,
} from "./billing-settings-database";

function config() {
  const value = readBillingRuntimeConfiguration(runtimeEnvironment());
  if (!value) throw new RequestDenied(503);
  return value;
}
function json(body: object, status = 200) {
  const response = NextResponse.json(body, { status });
  for (const [key, value] of Object.entries({
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Netlify-CDN-Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  }))
    response.headers.set(key, value);
  return response;
}
function path(request: NextRequest) {
  if (request.nextUrl.pathname !== "/api/billing/settings" || request.nextUrl.search)
    throw new RequestDenied(400);
}
function cookie(request: NextRequest, name: string) {
  const parts = (request.headers.get("cookie") ?? "").split(";");
  if (
    parts.filter((part) => part.includes("=") && part.slice(0, part.indexOf("=")).trim() === name)
      .length > 1
  )
    throw new RequestDenied(400);
  return request.cookies.get(name)?.value;
}
/** Same-host CSRF preparation only; no Auth, billing history, policy read or mutation. */
export function billingSettingsPrepare(request: NextRequest): NextResponse {
  try {
    path(request);
    const configuration = config();
    requireHost(request, configuration.appOrigin);
    const site = request.headers.get("sec-fetch-site"),
      origin = request.headers.get("origin");
    if (
      (site !== null && site !== "same-origin" && site !== "none") ||
      (origin !== null && origin !== configuration.appOrigin)
    )
      throw new RequestDenied();
    const name = staffCookieName(configuration, "csrf"),
      previous = cookie(request, name);
    const csrf =
      previous && validCsrfToken(previous, configuration.csrfSecret)
        ? previous
        : newCsrfToken(configuration.csrfSecret);
    const response = json({ state: "prepared", csrf });
    response.cookies.set(name, csrf, {
      path: "/",
      httpOnly: true,
      secure: configuration.secureCookies,
      sameSite: "lax",
      maxAge: 1800,
    });
    return response;
  } catch {
    return json({ state: "denied" }, 503);
  }
}
/** Fixed cofounder-policy read/factors/change with native admission and separate exact own TOTP.
 * Acknowledged COMMIT survives cookie finishing failures; ambiguity never permits retries or activation.
 */
export async function billingSettingsPost(request: NextRequest): Promise<NextResponse> {
  let auth: StaffAuthRequest | undefined,
    acknowledged: NextResponse | undefined,
    dispatched = false;
  try {
    path(request);
    const configuration = config();
    requireMutationOrigin(request, configuration.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "command", "code", "factor_id"],
      65536,
    );
    requireCsrf(
      cookie(request, staffCookieName(configuration, "csrf")),
      form.csrf ?? "",
      configuration.csrfSecret,
    );
    if (
      !["read", "factors", "change"].includes(form.action) ||
      (form.action !== "change" &&
        ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key)))
    )
      throw new RequestDenied(400);
    const command =
      form.action === "change"
        ? billingSettingsCommand.parse(JSON.parse(form.command ?? ""))
        : null;
    const handle = cookie(request, staffCookieName(configuration, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(configuration, "session", digest);
    auth = createStaffAuthRequest(request, configuration, form.action === "read");
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const before = await readBillingSettings(configuration, identity, digest);
    requireStaffIdentityRequest(auth, identity, true);
    if (before.state !== "policy") throw new RequestDenied(403);
    if (form.action === "read") {
      auth.suppressAuthCookiePublication();
      return json(before);
    }
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      auth.suppressAuthCookiePublication();
      return json({ state: "factors", ...factors });
    }
    if (
      !command ||
      !billingSettingsCanChange(before.record, command) ||
      (command.kind === "policy_save" &&
        command.fields.paystackEnabled !== (before.record?.fields.paystackEnabled ?? false)) ||
      (command.kind === "policy_approve" && (before.security.owner || before.security.ownDraft)) ||
      ((command.kind === "policy_publish" || command.kind === "policy_withdraw") &&
        !before.security.owner) ||
      !/^\d{6}$/.test(form.code ?? "")
    )
      throw new RequestDenied(409);
    await requireStaffAttempt(configuration, "mfa", identity.userId);
    dispatched = true;
    const proof = await verifyBillingSettingsStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeBillingSettings(configuration, proof, command);
    if (result.state === "unknown" || result.state === "denied")
      auth.suppressAuthCookiePublication();
    const response = json(
      result,
      result.state === "unknown" ? 503 : result.state === "denied" ? 409 : 200,
    );
    if (result.state === "committed") acknowledged = response;
    return auth.finish(response);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (acknowledged) return acknowledged;
    return json(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
  } finally {
    auth?.close();
  }
}
/** Unsupported methods are inert, with empty HEAD and no preparation/Auth/database work. */
export function billingSettingsMethodDenied(request: NextRequest): NextResponse {
  let response: NextResponse;
  try {
    path(request);
    requireHost(request, config().appOrigin);
    response = json({ state: "denied" }, 405);
    response.headers.set("Allow", "GET, POST");
  } catch {
    response = json({ state: "denied" }, 503);
  }
  return request.method === "HEAD"
    ? new NextResponse(null, { status: response.status, headers: response.headers })
    : response;
}
