import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHash } from "node:crypto";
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
import {
  invitationAcceptanceCommand,
  invitationAcceptanceLink,
  invitationAcceptanceSubmission,
} from "./invitation-acceptance-contract";
import { readInvitationAcceptanceConfiguration } from "./invitation-acceptance-configuration";
import { readInvitationAcceptance, acceptInvitation } from "./invitation-acceptance-database";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyInvitationAcceptanceStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
function configuration() {
  const config = readInvitationAcceptanceConfiguration(runtimeEnvironment());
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
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function path(request: NextRequest) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/invitation-acceptance" || url.search) throw new RequestDenied(400);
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
/** CSRF only; bearer fragments never enter the request URL or cause a GET acceptance/read. */
export function invitationAcceptancePrepare(request: NextRequest) {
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
/** Explicit token-bound own review/factors/acceptance; current signed intended UUID is native rechecked without preexisting membership.
 * @remarks Raw token is hashed server-side and never persisted/echoed. Acceptance uses fresh own exact-command TOTP,
 * atomically preserves Auth UUID/customer history, grants no private handle and never retries ambiguous writes.
 */
export async function invitationAcceptancePost(request: NextRequest) {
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
      "link",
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
      !["review", "factors", "accept"].includes(form.action) ||
      (form.action !== "accept" &&
        ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key)))
    )
      throw new RequestDenied(400);
    if (cookie(request, staffCookieName(config, "session"))) throw new RequestDenied(409);
    const link = invitationAcceptanceLink.parse(JSON.parse(form.link ?? "")),
      digest = createHash("sha256").update(link.token, "ascii").digest("hex");
    await requireStaffAttempt(config, "mfa", form.csrf);
    auth = createStaffAuthRequest(request, config);
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity);
    await requireStaffAttempt(config, "mfa", identity.userId);
    const review = await readInvitationAcceptance(config, identity, link.id, digest);
    requireStaffIdentityRequest(auth, identity);
    if (review.state !== "review") throw new RequestDenied(403);
    if (form.action === "review") return auth.finish(json(review));
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    const submitted = invitationAcceptanceSubmission.parse(JSON.parse(form.command ?? ""));
    const command = invitationAcceptanceCommand.parse({ ...submitted, tokenDigest: digest });
    if (
      command.id !== link.id ||
      command.version !== review.version ||
      !review.documents.some(
        (item) =>
          item.kind === "terms" &&
          item.id === command.termsId &&
          item.digest === command.termsDigest,
      ) ||
      !review.documents.some(
        (item) =>
          item.kind === "privacy" &&
          item.id === command.privacyId &&
          item.digest === command.privacyDigest,
      )
    )
      throw new RequestDenied(409);
    if (
      !/^\d{6}$/.test(form.code ?? "") ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(form.factor_id ?? "")
    )
      throw new RequestDenied(400);
    attempted = true;
    const proof = await verifyInvitationAcceptanceStepUp(
      auth,
      identity,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await acceptInvitation(config, proof, command);
    if (result.state === "unknown") auth.suppressAuthCookiePublication();
    if (
      result.state === "accepted" &&
      (result.targetKind !== review.targetKind ||
        result.role !== review.role ||
        [...result.sections].sort().join(",") !== [...review.sections].sort().join(","))
    )
      throw new Error("Acceptance scope mismatch.");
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
/** Unsupported methods are inert and HEAD is bodyless. */
export function invitationAcceptanceMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
