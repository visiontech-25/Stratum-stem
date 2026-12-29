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
import { readStaffPolicyConfiguration } from "./staff-policy-configuration";
import { staffPolicyCommand } from "./staff-policy-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import {
  listAdmissionTotpFactors,
  verifyAdmissionTotp,
  verifyStaffPolicyStepUp,
} from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { readOwnStaffPolicy, acceptOwnStaffPolicy } from "./staff-policy-database";

function configuration() {
  const config = readStaffPolicyConfiguration(runtimeEnvironment());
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
  if (url.pathname !== "/api/staff-policy" || url.search) throw new RequestDenied(400);
}

/** Issues signed host-only CSRF only; GET never reads staff documents or accepts terms. */
export function staffPolicyPrepare(request: NextRequest) {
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

/** Fixed own-policy actions before admission: own factors, explicit TOTP document read, or exact fresh-TOTP acceptance.
 * @remarks Does not issue/replace a private handle, bypass revocation, publish policy or grant membership.
 * A malformed/lost attempted acknowledgement stays unknown and is never automatically retried.
 */
export async function staffPolicyPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    acknowledged: NextResponse | undefined,
    mutationDispatched = false;
  try {
    fixedPath(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(request, ["csrf", "action", "command", "code", "factor_id"]);
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["factors", "documents", "accept"].includes(form.action)) throw new RequestDenied(400);
    if (
      (form.action === "factors" &&
        ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))) ||
      (form.action === "documents" && Object.hasOwn(form, "command"))
    )
      throw new RequestDenied(400);
    const command =
      form.action === "accept" ? staffPolicyCommand.parse(JSON.parse(form.command ?? "")) : null;
    await requireStaffAttempt(config, "mfa", form.csrf);
    auth = createStaffAuthRequest(request, config);
    let identity = await verifyStaffIdentity(auth);
    await requireStaffAttempt(config, "mfa", identity.userId);
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (form.action === "documents") {
      identity = await verifyAdmissionTotp(auth, identity, form.code ?? "", form.factor_id ?? "");
      const projection = await readOwnStaffPolicy(config, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json(projection, projection.state === "documents" ? 200 : 403));
    }
    if (!command) throw new RequestDenied(400);
    requireStaffIdentityRequest(auth, identity, true);
    // Resolve exact current native IDs/digests before spending this acknowledgement's fresh challenge.
    const projection = await readOwnStaffPolicy(config, identity);
    if (projection.state !== "documents") throw new RequestDenied(403);
    const terms = projection.documents.find((document) => document.kind === "terms"),
      privacy = projection.documents.find((document) => document.kind === "privacy");
    if (
      !terms ||
      !privacy ||
      terms.id !== command.termsId ||
      terms.digest !== command.termsDigest ||
      privacy.id !== command.privacyId ||
      privacy.digest !== command.privacyDigest
    )
      throw new RequestDenied(409);
    const proof = await verifyStaffPolicyStepUp(
      auth,
      identity,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    mutationDispatched = true;
    const result = await acceptOwnStaffPolicy(config, proof, command);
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

/** Inert method denial; HEAD is bodyless and no Auth/native/provider operation occurs. */
export function staffPolicyMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
