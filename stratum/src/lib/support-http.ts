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
import { readSupportConfiguration } from "./support-configuration";
import { supportReadCommand, supportChangeCommand } from "./support-contract";
import { readSupport, changeSupport } from "./support-database";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifySupportStepUp } from "./staff-mfa";
import { privateHandleDigest } from "./staff-session-database";
import { requireStaffAttempt } from "./staff-abuse-control";
function configuration() {
  const config = readSupportConfiguration(runtimeEnvironment());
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
  if (url.pathname !== "/api/support" || url.search) throw new RequestDenied(400);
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
/** CSRF preparation only; GET never reads customer reports or invokes Auth. */
export function supportPrepare(request: NextRequest) {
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
/** Fixed explicit support read/factors/change with native current purpose, own exact TOTP and strict receipts.
 * @remarks No recipient/contact/mail/rights command. Ambiguous verification or changes are not retried.
 */
export async function supportPost(request: NextRequest) {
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
    const read = supportReadCommand.parse(JSON.parse(form.read ?? ""));
    const command =
      form.action === "change" ? supportChangeCommand.parse(JSON.parse(form.command ?? "")) : null;
    if (
      (form.action !== "read" && (read.kind !== "thread" || read.after !== null)) ||
      (command &&
        (read.kind !== "thread" ||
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
    const current = await readSupport(config, identity, digest, read);
    requireStaffIdentityRequest(auth, identity, true);
    if (!["queue", "thread"].includes(current.state)) throw new RequestDenied(403);
    if (form.action === "read") return auth.finish(json(current));
    if (
      current.state !== "thread" ||
      current.redactedAt !== null ||
      (command && command.version !== current.version)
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
    const proof = await verifySupportStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeSupport(config, proof, command);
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
/** Unsupported methods are inert and HEAD has no body. */
export function supportMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
