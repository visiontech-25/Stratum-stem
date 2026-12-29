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
import { readMediaRuntimeConfiguration } from "./media-runtime-configuration";
import {
  mediaCommand,
  mediaDestination,
  mediaPortal,
  mediaReadCommand,
  type MediaPortal,
} from "./media-contract";
import { imageMediaLink, videoMediaLink } from "./media-link-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyMediaStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { changeMedia, listMedia, readMediaHistory } from "./media-database";

function configuration() {
  const config = readMediaRuntimeConfiguration(runtimeEnvironment());
  if (!config) throw new RequestDenied(503);
  return config;
}
function json(body: object, status = 200) {
  const reply = NextResponse.json(body, { status });
  for (const [key, value] of Object.entries({
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Netlify-CDN-Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  }))
    reply.headers.set(key, value);
  return reply;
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
function fixedPath(request: NextRequest, portal: MediaPortal) {
  if (new URL(request.url).pathname !== `/api/media/${portal}` || new URL(request.url).search)
    throw new RequestDenied(400);
}

/** Host-bound GET prepares CSRF only; it reads no private identity, media, cookies containing Auth or providers. */
export function mediaPrepare(request: NextRequest, portal: MediaPortal) {
  try {
    mediaPortal.parse(portal);
    fixedPath(request, portal);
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

/** Fixed portal catalogue/history and exact own-TOTP content/publication/revert requests.
 * @remarks History/revert is separately reviewed; revert creates a new draft, preserves the public snapshot
 * and revalidates historical links and both destination permissions. No provider fetch or automatic retry.
 */
export async function mediaPost(request: NextRequest, portal: MediaPortal) {
  let auth: StaffAuthRequest | undefined;
  let mutationDispatched = false;
  let acknowledged: ReturnType<typeof json> | undefined;
  try {
    mediaPortal.parse(portal);
    fixedPath(request, portal);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "destination", "read", "command", "code", "factor_id"],
      65536,
    );
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["list", "history", "factors", "change"].includes(form.action))
      throw new RequestDenied(400);
    const destination = mediaDestination.parse(form.destination);
    if (
      form.action !== "change" &&
      ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))
    )
      throw new RequestDenied(400);
    if (form.action !== "history" && Object.hasOwn(form, "read")) throw new RequestDenied(400);
    const read =
      form.action === "history" ? mediaReadCommand.parse(JSON.parse(form.read ?? "")) : null;
    if (
      read &&
      (read.kind !== "history" || read.portal !== portal || read.destination !== destination)
    )
      throw new RequestDenied(400);
    const command =
      form.action === "change" ? mediaCommand.parse(JSON.parse(form.command ?? "")) : null;
    if (
      command &&
      (command.portal !== portal || Buffer.byteLength(JSON.stringify(command), "utf8") > 7000)
    )
      throw new RequestDenied(400);
    if (
      (read || command?.kind === "revert") &&
      runtimeEnvironment().MEDIA_HISTORY_REVERT_REVIEWED !== "true"
    )
      throw new RequestDenied(503);
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(
      request,
      config,
      form.action === "list" || form.action === "history",
    );
    let identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    if (read?.kind === "history") {
      const history = await readMediaHistory(config, identity, digest, read);
      requireStaffIdentityRequest(auth, identity, true);
      if (history.state !== "history") throw new RequestDenied(403);
      return auth.finish(json(history));
    }
    const projection = await listMedia(config, identity, digest, portal, destination);
    requireStaffIdentityRequest(auth, identity, true);
    if (projection.state !== "listed") throw new RequestDenied(403);
    if (form.action === "list") return auth.finish(json(projection));
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!command || !/^\d{6}$/.test(form.code ?? "")) throw new RequestDenied(400);
    const existing = projection.records.find((record) => record.id === command.id);
    if (
      existing
        ? existing.version !== command.version
        : command.kind !== "save" || command.version !== 0
    )
      throw new RequestDenied(409);
    if (command.kind === "save") {
      if (command.record.destination !== destination) throw new RequestDenied(400);
      const canonicalUrl =
        portal === "images"
          ? imageMediaLink(command.record.url, config.imageHosts).url
          : videoMediaLink(portal, command.record.url).url;
      if (canonicalUrl !== command.record.url) throw new RequestDenied(400);
      if (portal === "images" && !command.record.alt.trim()) throw new RequestDenied(400);
    }
    await requireStaffAttempt(config, "mfa", identity.userId);
    mutationDispatched = true;
    const proof = await verifyMediaStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    identity = proof.identity;
    requireStaffIdentityRequest(auth, identity, true);
    const result = await changeMedia(config, proof, command, destination);
    // Preserve acknowledged COMMIT evidence even if request/identity expires after the operation.
    if (result.state === "unknown") auth.suppressAuthCookiePublication();
    acknowledged = json(
      result,
      result.state === "unknown" ? 503 : result.state === "denied" ? 409 : 200,
    );
    return auth.finish(acknowledged);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (acknowledged) return acknowledged;
    const status = mutationDispatched ? 503 : error instanceof RequestDenied ? error.status : 400;
    const reply = json({ state: mutationDispatched ? "unknown" : "denied" }, status);
    return auth ? auth.finish(reply) : reply;
  }
}

/** Explicit inert unsupported-method response, including empty HEAD; no Auth, store or database work. */
export function mediaMethodDenied(request: NextRequest) {
  const response = new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
  return response;
}
