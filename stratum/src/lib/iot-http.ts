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
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { verifyStaffIdentity, requireStaffIdentityRequest } from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyIotStepUp } from "./staff-mfa";
import { requireStaffAttempt } from "./staff-abuse-control";
import { privateHandleDigest } from "./staff-session-database";
import { readIotConfiguration, type IotConfiguration } from "./iot-configuration";
import { readIotProject, changeIotProject } from "./iot-database";
import { iotInput, iotCommand, iotStored, iotAdminRecord } from "./iot-contract";
import { sealIotConnection, openIotConnection } from "./iot-envelope";
import { readIotMqtt } from "./iot-mqtt";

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
function config() {
  const result = readIotConfiguration(runtimeEnvironment(), "admin");
  if (!result) throw new RequestDenied(503);
  return result;
}
function fixed(request: NextRequest) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/iot" || url.search) throw new RequestDenied(400);
}
function cookie(request: NextRequest, name: string) {
  if (
    (request.headers.get("cookie") ?? "")
      .split(";")
      .filter((value) => value.trim().split("=", 1)[0] === name).length > 1
  )
    throw new RequestDenied(400);
  return request.cookies.get(name)?.value;
}
function present(stored: z.infer<typeof iotStored>, configuration: IotConfiguration) {
  const connection = stored.envelope
    ? openIotConnection(
        stored.envelope,
        stored.id,
        stored.credentialVersion,
        configuration.envelopeKey,
      )
    : null;
  return iotAdminRecord.parse({
    id: stored.id,
    version: stored.version,
    dashboard: stored.dashboard,
    configured: stored.configured,
    enabled: stored.enabled,
    verified: stored.verified,
    sample: stored.sample,
    endpoint: connection?.endpoint ?? null,
    topic: connection?.topic ?? null,
  });
}
/** Prepare same-origin CSRF only; no identity, database or broker read occurs on GET. */
export function iotPrepare(request: NextRequest) {
  try {
    fixed(request);
    const configuration = config();
    requireHost(request, configuration.appOrigin);
    const site = request.headers.get("sec-fetch-site"),
      origin = request.headers.get("origin");
    if (
      (site !== null && site !== "same-origin" && site !== "none") ||
      (origin !== null && origin !== configuration.appOrigin)
    )
      throw new RequestDenied();
    const name = staffCookieName(configuration, "csrf"),
      existing = cookie(request, name);
    const csrf =
      existing && validCsrfToken(existing, configuration.csrfSecret)
        ? existing
        : newCsrfToken(configuration.csrfSecret);
    const response = json({ state: "prepared", csrf });
    response.cookies.set(name, csrf, {
      path: "/",
      httpOnly: true,
      secure: configuration.secureCookies,
      sameSite: "lax",
      maxAge: 1800,
    });
    return response;
  } catch {
    return json({ state: "denied" }, 503);
  }
}
/** Manage one existing dashboard under current staff/portfolio authority and exact-command own TOTP.
 * Passwords are encrypted before persistence and never returned. Verification requires real fresh MQTT data.
 * Known COMMIT receipts survive cookie finishing errors; uncertain changes return unknown and cannot be retried automatically.
 */
export async function iotPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    acknowledged: NextResponse | undefined,
    dispatched = false;
  try {
    fixed(request);
    const configuration = config();
    requireMutationOrigin(request, configuration.appOrigin);
    const form = await boundedForm(
      request,
      ["csrf", "action", "id", "command", "code", "factor_id"],
      16384,
    );
    requireCsrf(
      cookie(request, staffCookieName(configuration, "csrf")),
      form.csrf ?? "",
      configuration.csrfSecret,
    );
    if (!["read", "factors", "change"].includes(form.action)) throw new RequestDenied(400);
    if (
      form.action === "change"
        ? Object.hasOwn(form, "id")
        : ["command", "code", "factor_id"].some((name) => Object.hasOwn(form, name))
    )
      throw new RequestDenied(400);
    const input = form.action === "change" ? iotInput.parse(JSON.parse(form.command ?? "")) : null;
    const id = input?.id ?? z.string().uuid().parse(form.id);
    const handle = cookie(request, staffCookieName(configuration, "session"));
    if (!handle) throw new RequestDenied(401);
    const digest = privateHandleDigest(handle);
    await requireStaffAttempt(configuration, "session", digest);
    auth = createStaffAuthRequest(request, configuration, form.action === "read");
    const identity = await verifyStaffIdentity(auth);
    requireStaffIdentityRequest(auth, identity, true);
    const stored = await readIotProject(configuration, identity, digest, id, request.signal);
    requireStaffIdentityRequest(auth, identity, true);
    if (form.action === "read") {
      auth.close();
      return json({ state: "record", record: present(stored, configuration) });
    }
    if (form.action === "factors") {
      const factors = await listAdmissionTotpFactors(auth, identity);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ state: "factors", ...factors }));
    }
    if (!input || input.version !== stored.version || !/^\d{6}$/.test(form.code ?? ""))
      throw new RequestDenied(409);
    await requireStaffAttempt(configuration, "mfa", identity.userId);
    let command;
    if (input.kind === "configure")
      command = iotCommand.parse({
        kind: input.kind,
        id,
        version: input.version,
        envelope: sealIotConnection(
          input.connection,
          id,
          input.version + 1,
          configuration.envelopeKey,
        ),
        reviewReference: input.reviewReference,
      });
    else if (input.kind === "verify") {
      if (!stored.envelope) throw new RequestDenied(409);
      const connection = openIotConnection(
        stored.envelope,
        id,
        stored.credentialVersion,
        configuration.envelopeKey,
      );
      const sample = await readIotMqtt(connection, stored.dashboard, stored.sample, request.signal);
      command = iotCommand.parse({ ...input, dashboard: stored.dashboard, sample });
    } else command = iotCommand.parse(input);
    requireStaffIdentityRequest(auth, identity, true);
    dispatched = true;
    const proof = await verifyIotStepUp(
      auth,
      identity,
      digest,
      command,
      form.code ?? "",
      form.factor_id ?? "",
    );
    requireStaffIdentityRequest(auth, proof.identity, true);
    const result = await changeIotProject(configuration, proof, command, request.signal);
    acknowledged = json({ state: "committed", record: present(result, configuration) });
    return auth.finish(acknowledged);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (acknowledged) return acknowledged;
    return json(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
  } finally {
    auth?.close();
  }
}
/** Unsupported methods are inert, and HEAD is bodyless. */
export function iotMethodDenied(request: Request) {
  const response = json({ state: "denied" }, 405);
  response.headers.set("Allow", "GET, POST");
  return request.method === "HEAD"
    ? new NextResponse(null, { status: 405, headers: response.headers })
    : response;
}
