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
import {
  inquiryStaffConfiguration,
  inquiryDatabaseConfiguration,
} from "../server/backend/security/inquiry-configuration";
import { inquiryReadCommand, inquiryChangeCommand } from "../server/backend/contracts/inquiry";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyInquiryStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { changeInquiry, readInquiries } from "../server/backend/database/inquiry-operations";
import { dispatchInquiryMessage, inquirySendingConfigured } from "./inquiry-delivery-dispatch";

function configuration() {
  const staff = inquiryStaffConfiguration(runtimeEnvironment()),
    database = inquiryDatabaseConfiguration(runtimeEnvironment(), "staff");
  if (!staff || !database) throw new RequestDenied(503);
  return { staff, database };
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
function cookie(request: NextRequest, name: string) {
  const entries = (request.headers.get("cookie") ?? "").split(";");
  if (
    entries.length > 128 ||
    Buffer.byteLength(request.headers.get("cookie") ?? "", "utf8") > 65536 ||
    entries.filter((entry) => entry.split("=", 1)[0].trim() === name).length > 1
  )
    throw new RequestDenied(400);
  return request.cookies.get(name)?.value;
}
function path(request: NextRequest) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/inquiries" || url.search) throw new RequestDenied(400);
}

/** Prepares CSRF only; never reads private records or mutates inquiry/session authority. */
export function inquiryPrepare(request: NextRequest) {
  try {
    path(request);
    const { staff } = configuration();
    requireHost(request, staff.appOrigin);
    if (
      ![null, "same-origin", "none"].includes(request.headers.get("sec-fetch-site")) ||
      (request.headers.get("origin") !== null && request.headers.get("origin") !== staff.appOrigin)
    )
      throw new RequestDenied();
    const name = staffCookieName(staff, "csrf"),
      existing = cookie(request, name);
    const csrf =
      existing && validCsrfToken(existing, staff.csrfSecret)
        ? existing
        : newCsrfToken(staff.csrfSecret);
    const response = json({ state: "prepared", csrf });
    response.cookies.set(name, csrf, {
      path: "/",
      httpOnly: true,
      secure: staff.secureCookies,
      sameSite: "lax",
      maxAge: 1800,
    });
    return response;
  } catch {
    return json({ state: "denied" }, 503);
  }
}

/** Fixed private read/factor/change requests with exact native inquiry purpose and version-bound own TOTP.
 * @returns Explicit committed storage and separate delivery evidence; reads never mark handled.
 * @remarks No caller recipient or provider destination. Unknown mutations suppress cookie publication and are not retried.
 */
export async function inquiryPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    acknowledged: NextResponse | undefined,
    attempted = false;
  try {
    path(request);
    const { staff, database } = configuration();
    requireMutationOrigin(request, staff.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "command", "code", "factor_id"],
      65536,
    );
    requireCsrf(cookie(request, staffCookieName(staff, "csrf")), form.csrf ?? "", staff.csrfSecret);
    if (
      !["read", "factors", "change"].includes(form.action) ||
      (form.action !== "change" &&
        (Object.hasOwn(form, "code") || Object.hasOwn(form, "factor_id"))) ||
      (form.action === "factors" && Object.hasOwn(form, "command"))
    )
      throw new RequestDenied(400);
    const handle = cookie(request, staffCookieName(staff, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(staff, "session", digest);
    auth = createStaffAuthRequest(request, staff, form.action === "read");
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    if (form.action === "read") {
      const command = inquiryReadCommand.parse(JSON.parse(form.command ?? ""));
      const result = await readInquiries(database, identity, digest, command);
      requireStaffIdentityRequest(auth, identity, true);
      auth.close();
      return json(result, result.state === "denied" ? 403 : 200);
    }
    const command =
      form.action === "change" ? inquiryChangeCommand.parse(JSON.parse(form.command ?? "")) : null;
    if (command?.kind === "send" && !inquirySendingConfigured(runtimeEnvironment()))
      throw new RequestDenied(503);
    if (
      command &&
      ["retention", "hold", "anonymize", "export"].includes(command.kind) &&
      runtimeEnvironment().INQUIRY_PRIVACY_OPERATIONS_REVIEWED !== "true"
    )
      throw new RequestDenied(503);
    const before = await readInquiries(
      database,
      identity,
      digest,
      command ? { kind: "detail", id: command.id } : { kind: "notices" },
    );
    requireStaffIdentityRequest(auth, identity, true);
    if (before.state === "denied" || before.state === "unknown") throw new RequestDenied(403);
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!command || before.state !== "detail" || before.record.version !== command.version)
      throw new RequestDenied(409);
    await requireStaffAttempt(staff, "mfa", identity.userId);
    const proof = await verifyInquiryStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    attempted = true;
    const result = await changeInquiry(database, proof, command);
    if (result.state === "unknown") auth.suppressAuthCookiePublication();
    // Establish storage evidence before provider work; a lost send is never a successful storage retry.
    acknowledged = json(
      result,
      result.state === "unknown" ? 503 : result.state === "denied" ? 409 : 200,
    );
    if (command.kind === "send" && result.state === "committed" && result.messageId) {
      const delivery = await dispatchInquiryMessage(result.messageId, request);
      if (delivery.state === "unknown") auth.suppressAuthCookiePublication();
      acknowledged = json({ ...result, delivery });
    }
    return auth.finish(acknowledged);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (acknowledged) return acknowledged;
    return json(
      { state: attempted ? "unknown" : "denied" },
      attempted ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
  } finally {
    auth?.close();
  }
}

/** Unsupported methods have no preparation, Auth or database side effects. */
export function inquiryMethodDenied(request: NextRequest) {
  const response =
    request.method === "HEAD"
      ? new NextResponse(null, { status: 405 })
      : json({ state: "denied" }, 405);
  response.headers.set("Allow", "GET, POST");
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
