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
import { readCustomerEligibilityConfiguration } from "./customer-eligibility-configuration";
import { customerEligibilityCommand } from "./customer-eligibility-contract";
import {
  readCustomerEligibility,
  changeCustomerEligibility,
} from "./customer-eligibility-database";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyCustomerEligibilityStepUp } from "./staff-mfa";
import { privateHandleDigest } from "./staff-session-database";
import { requireStaffAttempt } from "./staff-abuse-control";
function configuration() {
  const config = readCustomerEligibilityConfiguration(runtimeEnvironment());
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
  if (url.pathname !== "/api/customer-eligibility" || url.search) throw new RequestDenied(400);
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
/** CSRF only; GET never queries an identity or records eligibility. */
export function customerEligibilityPrepare(request: NextRequest) {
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
/** Exact admitted cofounder eligibility read/factors/review/revoke; genuine review is required, no self-review or automatic grants.
 * @remarks Fresh own exact TOTP/version plus native policy/identity/history are independent. Unknown writes do not retry.
 */
export async function customerEligibilityPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    attempted = false,
    acknowledged: NextResponse | undefined;
  try {
    path(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(request, [
      "csrf",
      "action",
      "id",
      "command",
      "code",
      "factor_id",
    ]);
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
    const id = z.string().uuid().parse(form.id).toLowerCase();
    const command =
      form.action === "change"
        ? customerEligibilityCommand.parse(JSON.parse(form.command ?? ""))
        : null;
    if (
      command &&
      (command.id !== id ||
        !/^\d{6}$/.test(form.code ?? "") ||
        !z.string().uuid().safeParse(form.factor_id).success)
    )
      throw new RequestDenied(400);
    const handle = cookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config);
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    if (id === identity.userId) throw new RequestDenied(403);
    const current = await readCustomerEligibility(config, identity, digest, id);
    requireStaffIdentityRequest(auth, identity, true);
    if (current.state !== "eligibility") throw new RequestDenied(403);
    if (form.action === "read") return auth.finish(json(current));
    await requireStaffAttempt(config, "mfa", identity.userId);
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (
      !command ||
      command.version !== current.version ||
      (command.kind === "review" && command.policyVersion !== current.currentPolicyVersion)
    )
      throw new RequestDenied(409);
    attempted = true;
    const proof = await verifyCustomerEligibilityStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeCustomerEligibility(config, proof, command);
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
/** Unsupported methods are inert; HEAD contains no body. */
export function customerEligibilityMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
