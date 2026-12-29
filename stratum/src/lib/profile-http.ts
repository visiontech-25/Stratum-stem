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
import { readProfileRuntimeConfiguration } from "./profile-runtime-configuration";
import { profileCommand } from "./profile-contract";
import { imageMediaLink, publicMediaUrl } from "./media-link-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyProfileStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { changeProfile, readProfiles } from "./profile-database";

function configuration() {
  const config = readProfileRuntimeConfiguration(runtimeEnvironment());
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
function fixedPath(request: NextRequest, scope: "own" | "team") {
  const url = new URL(request.url);
  if (url.pathname !== `/api/profiles/${scope}` || url.search) throw new RequestDenied(400);
}

/** Prepares only signed host-bound CSRF. No identity, profile, membership or provider operation on GET. */
export function profilePrepare(request: NextRequest, scope: "own" | "team") {
  try {
    fixedPath(request, scope);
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

/** Separate own-profile and team approval POSTs with fixed scope, native AAL2 and exact-command MFA.
 * @remarks The own route never accepts someone else's identity; team cannot edit details or opt-in.
 * Known COMMIT evidence survives response finishing failure; unknown mutations are not retried.
 */
export async function profilePost(request: NextRequest, scope: "own" | "team") {
  let auth: StaffAuthRequest | undefined, acknowledged: NextResponse | undefined;
  let mutationDispatched = false;
  try {
    fixedPath(request, scope);
    const config = configuration();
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
    if (!["read", "factors", "change"].includes(form.action)) throw new RequestDenied(400);
    if (
      form.action !== "change" &&
      ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))
    )
      throw new RequestDenied(400);
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config);
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const projection = await readProfiles(config, identity, digest, scope);
    requireStaffIdentityRequest(auth, identity, true);
    if (projection.state !== scope) throw new RequestDenied(403);
    if (form.action === "read") return auth.finish(json(projection));
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    const command = profileCommand.parse(JSON.parse(form.command ?? ""));
    if (Buffer.byteLength(JSON.stringify(command), "utf8") > 18000) throw new RequestDenied(400);
    const own = command.kind === "save_own" || command.kind === "withdraw_own";
    if (own !== (scope === "own")) throw new RequestDenied(400);
    if (command.kind === "save_own") {
      if (command.fields.photoUrl !== null)
        command.fields.photoUrl = imageMediaLink(command.fields.photoUrl, config.imageHosts).url;
      for (const link of command.fields.links) {
        const url = publicMediaUrl(link.url);
        if (!config.linkHosts.includes(url.hostname) || url.search) throw new RequestDenied(400);
        link.url = url.href;
      }
      if (Buffer.byteLength(JSON.stringify({ public: command.fields.links }), "utf8") > 8000)
        throw new RequestDenied(400);
    }
    if (projection.state === "own" && own && projection.profile.version !== command.version)
      throw new RequestDenied(409);
    if (
      projection.state === "team" &&
      !own &&
      "publicId" in command &&
      !projection.profiles.some(
        (profile) => profile.publicId === command.publicId && profile.version === command.version,
      )
    )
      throw new RequestDenied(409);
    await requireStaffAttempt(config, "mfa", identity.userId);
    const proof = await verifyProfileStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    mutationDispatched = true;
    const result = await changeProfile(config, proof, command);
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

/** Inert explicit method denial; HEAD is empty and cannot prepare state or call a provider. */
export function profileMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
