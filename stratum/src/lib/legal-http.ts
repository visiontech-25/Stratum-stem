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
import { readLegalRuntimeConfiguration } from "./legal-runtime-configuration";
import { readStaffLegalConfiguration } from "./staff-legal-configuration";
import { legalCommand } from "./legal-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyLegalStepUp, verifyStaffLegalStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import {
  changeLegalDocument,
  listLegalDocuments,
  changeStaffLegalDocument,
  listStaffLegalDocuments,
} from "./legal-database";

type LegalAudience = "customer" | "staff";
function configuration(audience: LegalAudience) {
  const config =
    audience === "staff"
      ? readStaffLegalConfiguration(runtimeEnvironment())
      : readLegalRuntimeConfiguration(runtimeEnvironment());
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
function fixedPath(request: NextRequest, audience: LegalAudience) {
  const url = new URL(request.url);
  if (url.pathname !== (audience === "staff" ? "/api/staff-legal" : "/api/legal") || url.search)
    throw new RequestDenied(400);
}

/** Prepares signed host-only CSRF for a code-selected legal audience; GET never reads or accepts documents. */
export function legalPrepare(request: NextRequest, audience: LegalAudience = "customer") {
  try {
    fixedPath(request, audience);
    const config = configuration(audience);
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

/** Fixed audience-specific POST; native cofounder admission and fresh exact-command own TOTP are required.
 * @param audience Code-selected route scope, never a browser field. Credentials/functions/proofs stay separate.
 * @remarks No eligibility/policy/consent/acceptance writes. Staff replacement makes old acknowledgements stale;
 * the separate own-policy workflow restores current acceptance without replacing admission or rewriting history.
 * Acknowledged evidence survives response finishing failure; a lost attempted replacement stays unknown.
 */
export async function legalPost(request: NextRequest, audience: LegalAudience = "customer") {
  let auth: StaffAuthRequest | undefined, acknowledged: NextResponse | undefined;
  let mutationDispatched = false;
  try {
    fixedPath(request, audience);
    const config = configuration(audience);
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "command", "code", "factor_id"],
      131072,
    );
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["list", "factors", "change"].includes(form.action)) throw new RequestDenied(400);
    if (
      form.action !== "change" &&
      ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))
    )
      throw new RequestDenied(400);
    const command =
      form.action === "change" ? legalCommand.parse(JSON.parse(form.command ?? "")) : null;
    if (command && Buffer.byteLength(JSON.stringify(command), "utf8") > 20000)
      throw new RequestDenied(400);
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config);
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const projection = await (audience === "staff" ? listStaffLegalDocuments : listLegalDocuments)(
      config,
      identity,
      digest,
    );
    requireStaffIdentityRequest(auth, identity, true);
    if (projection.state !== "listed") throw new RequestDenied(403);
    if (form.action === "list") return auth.finish(json(projection));
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!command) throw new RequestDenied(400);
    const current = projection.records.find((record) => record.id === command.id);
    if (
      current
        ? current.version !== command.version
        : command.kind !== "save" || command.version !== 0
    )
      throw new RequestDenied(409);
    await requireStaffAttempt(config, "mfa", identity.userId);
    let result: Awaited<ReturnType<typeof changeLegalDocument>>;
    if (audience === "staff") {
      const proof = await verifyStaffLegalStepUp(
        auth,
        identity,
        digest,
        command,
        form.code ?? "",
        form.factor_id ?? "",
      );
      requireStaffIdentityRequest(auth, proof.identity, true);
      mutationDispatched = true;
      result = await changeStaffLegalDocument(config, proof, command);
    } else {
      const proof = await verifyLegalStepUp(
        auth,
        identity,
        digest,
        command,
        form.code ?? "",
        form.factor_id ?? "",
      );
      requireStaffIdentityRequest(auth, proof.identity, true);
      mutationDispatched = true;
      result = await changeLegalDocument(config, proof, command);
    }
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

/** Inert method denial; HEAD is empty and no Auth/SQL/provider work occurs. */
export function legalMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
