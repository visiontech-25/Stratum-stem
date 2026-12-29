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
import { readContentRuntimeConfiguration } from "./content-runtime-configuration";
import { contentCommand, contentReadCommand } from "./content-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyContentStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { changeContent, readContent, contentCanChange } from "./content-database";
function configuration() {
  const config = readContentRuntimeConfiguration(runtimeEnvironment());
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
function fixedPath(request: NextRequest) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/content" || url.search) throw new RequestDenied(400);
}
/** Host-only signed CSRF preparation; no private content/Auth read or publication on GET. */
export function contentPrepare(request: NextRequest) {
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
/** Fixed portal reads/factors/changes; live identity and native current section/version checks precede exact TOTP.
 * @returns Bounded purpose-specific evidence; acknowledged COMMIT survives response finishing failure.
 * @remarks Read-only Auth closes without publishing cookies. Denied/unknown suppress cookies. Every path closes dispatch.
 */
export async function contentPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    acknowledged: NextResponse | undefined,
    mutationDispatched = false;
  try {
    fixedPath(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "read", "command", "code", "factor_id"],
      131072,
    );
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["read", "factors", "change"].includes(form.action)) throw new RequestDenied(400);
    if (
      form.action === "change"
        ? Object.hasOwn(form, "read")
        : ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key))
    )
      throw new RequestDenied(400);
    const command =
      form.action === "change" ? contentCommand.parse(JSON.parse(form.command ?? "")) : null;
    const read = command
      ? contentReadCommand.parse({ kind: "record", portal: command.portal, id: command.id })
      : contentReadCommand.parse(JSON.parse(form.read ?? ""));
    if (read.kind === "version" || (form.action === "factors" && read.kind !== "record"))
      throw new RequestDenied(400);
    if (command && Buffer.byteLength(JSON.stringify(command), "utf8") > 32000)
      throw new RequestDenied(400);
    const handle = uniqueCookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config, form.action === "read");
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const projection = await readContent(config, identity, digest, read);
    requireStaffIdentityRequest(auth, identity, true);
    if (projection.state === "denied" || projection.state === "unknown")
      throw new RequestDenied(403);
    if (form.action === "read") {
      auth.close();
      return json(projection);
    }
    if (form.action === "factors") {
      if (projection.state !== "record") throw new RequestDenied(403);
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!command || !/^\d{6}$/.test(form.code ?? "") || projection.state !== "record")
      throw new RequestDenied(400);
    if (!contentCanChange(projection.record, command)) throw new RequestDenied(409);
    await requireStaffAttempt(config, "mfa", identity.userId);
    mutationDispatched = true;
    const proof = await verifyContentStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeContent(config, proof, command);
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
      { state: mutationDispatched ? "unknown" : "denied" },
      mutationDispatched ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
  } finally {
    auth?.close();
  }
}
/** Inert unsupported methods; no Auth, preparation, body, database or provider side effects. */
export function contentMethodDenied(request: NextRequest) {
  const response = json({ state: "denied" }, 405);
  response.headers.set("Allow", "GET, POST");
  return request.method === "HEAD"
    ? new NextResponse(null, { status: 405, headers: response.headers })
    : response;
}
