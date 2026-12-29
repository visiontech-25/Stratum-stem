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
  billingSheetReviewed,
  billingCompletedRefundReviewed,
  readBillingRuntimeConfiguration,
} from "./billing-runtime-configuration";
import {
  billingCommand,
  billingReadCommand,
  billingSheetRead,
  billingCostCommand,
} from "./billing-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyBillingStepUp } from "./staff-mfa";
import { billingHasRefundableCollection } from "./billing-evidence-guards";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import {
  readBilling,
  changeBilling,
  billingCanChange,
  readBillingSheet,
  changeBillingCost,
} from "./billing-database";
function configuration() {
  const config = readBillingRuntimeConfiguration(runtimeEnvironment());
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
function cookie(request: NextRequest, name: string) {
  const entries = (request.headers.get("cookie") ?? "").split(";");
  if (
    entries.filter(
      (entry) => entry.includes("=") && entry.slice(0, entry.indexOf("=")).trim() === name,
    ).length > 1
  )
    throw new RequestDenied(400);
  return request.cookies.get(name)?.value;
}
function path(request: NextRequest) {
  if (request.nextUrl.pathname !== "/api/billing" || request.nextUrl.search)
    throw new RequestDenied(400);
}
/** Signed same-host CSRF preparation only. No private payment, factor, Auth or customer read. */
export function billingPrepare(request: NextRequest): NextResponse {
  try {
    path(request);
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
/** Fixed private billing reads, factors and exact reconciliation/cost changes. Fresh own TOTP precedes native writes.
 * @returns Bounded private receipt; acknowledged COMMIT survives response finishing errors. No automatic retry.
 * @remarks Read-only Auth closes without publishing cookies. Denied/unknown suppress cookies on every path.
 */
export async function billingPost(request: NextRequest): Promise<NextResponse> {
  let auth: StaffAuthRequest | undefined,
    acknowledged: NextResponse | undefined,
    mutationDispatched = false;
  try {
    path(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "read", "command", "code", "factor_id"],
      16384,
    );
    requireCsrf(
      cookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (
      !["read", "factors", "change"].includes(form.action) ||
      (form.action === "change"
        ? Object.hasOwn(form, "read")
        : ["command", "code", "factor_id"].some((key) => Object.hasOwn(form, key)))
    )
      throw new RequestDenied(400);
    const rawCommand: unknown = form.action === "change" ? JSON.parse(form.command ?? "") : null;
    const cost =
      rawCommand &&
      typeof rawCommand === "object" &&
      "kind" in rawCommand &&
      rawCommand.kind === "cost_save"
        ? billingCostCommand.parse(rawCommand)
        : null;
    const command = form.action === "change" && !cost ? billingCommand.parse(rawCommand) : null;
    if (
      command?.kind === "record_completed_refund" &&
      !billingCompletedRefundReviewed(runtimeEnvironment())
    )
      throw new RequestDenied(503);
    const rawRead: unknown = command || cost ? null : JSON.parse(form.read ?? "");
    const report = cost
      ? billingSheetRead.parse({ kind: "cost_record", id: cost.id })
      : rawRead &&
          typeof rawRead === "object" &&
          "kind" in rawRead &&
          ["sheet", "sheet_export", "costs", "cost_record"].includes(String(rawRead.kind))
        ? billingSheetRead.parse(rawRead)
        : null;
    if (report && !billingSheetReviewed(runtimeEnvironment())) throw new RequestDenied(503);
    const read = report
      ? null
      : command
        ? billingReadCommand.parse({ kind: "record", reference: command.reference })
        : billingReadCommand.parse(rawRead);
    if (
      form.action === "factors" &&
      (report ? report.kind !== "cost_record" : read?.kind !== "record")
    )
      throw new RequestDenied(400);
    const handle = cookie(request, staffCookieName(config, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(config, "session", digest);
    auth = createStaffAuthRequest(request, config, form.action === "read");
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    if (report) {
      const before = await readBillingSheet(config, identity, digest, report);
      requireStaffIdentityRequest(auth, identity, true);
      if (before.state === "denied" || before.state === "unknown") throw new RequestDenied(403);
      if (form.action === "read") {
        auth.close();
        return json(before);
      }
      if (
        before.state !== "cost_record" ||
        !before.canWrite ||
        (cost &&
          ((before.record?.version ?? 0) !== cost.version ||
            before.record?.fields.reviewReference === cost.fields.reviewReference))
      )
        throw new RequestDenied(409);
      if (form.action === "factors") {
        const factors = await listAdmissionTotpFactors(auth, identity);
        requireStaffIdentityRequest(auth, identity, true);
        auth.suppressAuthCookiePublication();
        return json({ state: "factors", ...factors });
      }
      if (!cost || !/^\d{6}$/.test(form.code ?? "")) throw new RequestDenied(400);
      await requireStaffAttempt(config, "mfa", identity.userId);
      mutationDispatched = true;
      const proof = await verifyBillingStepUp(
        auth,
        identity,
        digest,
        cost,
        form.code ?? "",
        form.factor_id ?? "",
      );
      requireStaffIdentityRequest(auth, proof.identity, true);
      const result = await changeBillingCost(config, proof, cost);
      if (result.state === "unknown" || result.state === "denied")
        auth.suppressAuthCookiePublication();
      const response = json(
        result,
        result.state === "unknown" ? 503 : result.state === "denied" ? 409 : 200,
      );
      if (result.state === "cost_committed") acknowledged = response;
      return auth.finish(response);
    }
    if (!read) throw new RequestDenied(400);
    const before = await readBilling(config, identity, digest, read);
    requireStaffIdentityRequest(auth, identity, true);
    if (before.state === "denied" || before.state === "unknown") throw new RequestDenied(403);
    if (form.action === "read") {
      auth.close();
      return json(before);
    }
    if (
      before.state !== "record" ||
      !before.evidence ||
      !(
        (billingCompletedRefundReviewed(runtimeEnvironment()) &&
          billingHasRefundableCollection(before.evidence)) ||
        (before.evidence.record.method === "mpesa_till" &&
          before.evidence.record.allowedMethods.manual &&
          ["submitted", "rejected", "cancelled", "expired"].includes(
            before.evidence.record.status,
          ) &&
          before.evidence.record.resolution?.state !== "refund_recorded") ||
        (before.evidence.decision === null &&
          before.evidence.record.method === "paystack" &&
          before.evidence.record.status === "pending" &&
          before.evidence.record.providerState === "verified_transfer" &&
          before.evidence.provider?.domain === "live")
      )
    )
      throw new RequestDenied(409);
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      auth.suppressAuthCookiePublication();
      return json({ state: "factors", ...factors });
    }
    if (!command || !billingCanChange(before, command) || !/^\d{6}$/.test(form.code ?? ""))
      throw new RequestDenied(409);
    await requireStaffAttempt(config, "mfa", identity.userId);
    mutationDispatched = true;
    const proof = await verifyBillingStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeBilling(config, proof, command);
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
/** Unsupported methods are inert, including empty HEAD errors; no Auth/preparation/database side effects. */
export function billingMethodDenied(request: NextRequest): NextResponse {
  let response: NextResponse;
  try {
    path(request);
    requireHost(request, configuration().appOrigin);
    response = json({ state: "denied" }, 405);
    response.headers.set("Allow", "GET, POST");
  } catch {
    response = json({ state: "denied" }, 503);
  }
  return request.method === "HEAD"
    ? new NextResponse(null, { status: response.status, headers: response.headers })
    : response;
}
