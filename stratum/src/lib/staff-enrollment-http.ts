import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { randomUUID } from "node:crypto";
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
import { readStaffEnrollmentConfiguration } from "./staff-enrollment-configuration";
import { staffEnrollmentReply, staffEnrollmentSetup } from "./staff-enrollment-contract";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import {
  verifyStaffIdentity,
  verifyStaffTokenIdentity,
  requireStaffIdentityRequest,
  runVerifiedStaffAuthOperation,
} from "./staff-live-identity";
import { requireStaffAttempt } from "./staff-abuse-control";
import { readStaffEnrollment, changeStaffEnrollment } from "./staff-enrollment-database";

const target = z.strictObject({ id: z.string().uuid(), version: z.literal(2) });
function configuration() {
  const config = readStaffEnrollmentConfiguration(runtimeEnvironment());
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
      "X-Content-Type-Options": "nosniff",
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
  if (url.pathname !== "/api/staff-enrollment" || url.search) throw new RequestDenied(400);
}
function requireEnrollment(
  reply: z.infer<typeof staffEnrollmentReply>,
  id: string,
  phase: "reserved" | "unverified" | "verification_attempted" | "challenged" | "verified",
) {
  if (reply.state !== "enrollment" || reply.id !== id || reply.phase !== phase)
    throw new Error("Initial enrollment unconfirmed.");
  return reply;
}

/** Host-only signed CSRF preparation; GET never enrolls, reads factors or presents setup secrets. */
export function staffEnrollmentPrepare(request: NextRequest) {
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

/** Fixed initial own-factor read/start/verify/settle workflow; reserves before every provider mutation.
 * @remarks Verified active staff or exact authorized pending intended identity, native original issuance/revocation
 * and exact challenge binding are mandatory. Pending eligibility grants only own setup, never membership/admission.
 * Only start returns a bounded manual secret once; no QR/URI rendering, logging, caching, reset or unenrollment.
 * Any unconfirmed post-reservation outcome locks repetition; settle is an explicit native-only read/finish, not another verify.
 */
export async function staffEnrollmentPost(request: NextRequest) {
  let auth: StaffAuthRequest | undefined,
    workflowAttempted = false;
  try {
    fixedPath(request);
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const form = await boundedForm(request, ["csrf", "action", "target", "code"]);
    requireCsrf(
      uniqueCookie(request, staffCookieName(config, "csrf")),
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (!["read", "start", "verify", "settle"].includes(form.action)) throw new RequestDenied(400);
    if (form.action !== "verify" && ["target", "code"].some((key) => Object.hasOwn(form, key)))
      throw new RequestDenied(400);
    const submitted = form.action === "verify" ? target.parse(JSON.parse(form.target ?? "")) : null;
    if (submitted && !/^\d{6}$/.test(form.code ?? "")) throw new RequestDenied(400);
    await requireStaffAttempt(config, "mfa", form.csrf);
    auth = createStaffAuthRequest(request, config);
    let identity = await verifyStaffIdentity(auth);
    await requireStaffAttempt(config, "mfa", identity.userId);
    const current = await readStaffEnrollment(config, identity);
    requireStaffIdentityRequest(auth, identity);
    if (current.state === "denied" || current.state === "unknown" || form.action === "read")
      return auth.finish(
        json(current, current.state === "denied" ? 403 : current.state === "unknown" ? 503 : 200),
      );
    if (form.action === "start") {
      if (current.state !== "eligible" || identity.assurance !== "aal1")
        throw new RequestDenied(409);
      const id = randomUUID();
      workflowAttempted = true;
      const reserved = await changeStaffEnrollment(config, identity, {
        kind: "reserve",
        id,
        version: 0,
      });
      if (reserved.state === "denied") return auth.finish(json(reserved, 409));
      requireEnrollment(reserved, id, "reserved");
      requireStaffIdentityRequest(auth, identity);
      const enrolled = await runVerifiedStaffAuthOperation(auth, identity, { kind: "enroll" }, () =>
        auth!.client.auth.mfa.enroll({ factorType: "totp" }),
      );
      if (enrolled.error !== null || !enrolled.data || enrolled.data.type !== "totp")
        throw new Error("Enrollment unconfirmed.");
      const setup = staffEnrollmentSetup.parse({
        state: "setup",
        id,
        version: 2,
        factorId: enrolled.data.id,
        secret: enrolled.data.totp?.secret,
      });
      // Discard provider-generated markup/URI; only the validated manual secret reaches this one private response.
      enrolled.data.totp.qr_code = "";
      enrolled.data.totp.uri = "";
      enrolled.data.totp.secret = "";
      const attached = await changeStaffEnrollment(config, identity, {
        kind: "attach",
        id,
        version: 1,
        factorId: setup.factorId,
      });
      requireEnrollment(attached, id, "unverified");
      requireStaffIdentityRequest(auth, identity);
      return auth.finish(json(setup));
    }
    if (form.action === "settle") {
      requireStaffIdentityRequest(auth, identity, true);
      if (current.state === "enrollment" && current.phase === "verified")
        return auth.finish(json(current));
      if (current.state !== "enrollment" || current.phase !== "challenged" || !current.challengeId)
        throw new RequestDenied(409);
      workflowAttempted = true;
      const settled = await changeStaffEnrollment(config, identity, {
        kind: "finish",
        id: current.id,
        version: 4,
        challengeId: current.challengeId,
      });
      if (settled.state !== "enrollment" || settled.phase !== "verified")
        throw new Error("Settlement unconfirmed.");
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json(settled));
    }
    if (
      !submitted ||
      current.state !== "enrollment" ||
      current.phase !== "unverified" ||
      current.id !== submitted.id ||
      current.version !== submitted.version ||
      !current.factorId
    )
      throw new RequestDenied(409);
    workflowAttempted = true;
    const reserved = await changeStaffEnrollment(config, identity, {
      kind: "verify",
      id: current.id,
      version: 2,
    });
    if (reserved.state === "denied") return auth.finish(json(reserved, 409));
    requireEnrollment(reserved, current.id, "verification_attempted");
    requireStaffIdentityRequest(auth, identity);
    const factorId = current.factorId;
    const challenge = await runVerifiedStaffAuthOperation(
      auth,
      identity,
      { kind: "challenge", factorId },
      () => auth!.client.auth.mfa.challenge({ factorId }),
    );
    if (
      challenge.error !== null ||
      !challenge.data ||
      challenge.data.type !== "totp" ||
      !z.string().uuid().safeParse(challenge.data.id).success
    )
      throw new Error("Enrollment challenge unconfirmed.");
    const challengeId = challenge.data.id;
    const bound = await changeStaffEnrollment(config, identity, {
      kind: "bind",
      id: current.id,
      version: 3,
      challengeId,
    });
    requireEnrollment(bound, current.id, "challenged");
    requireStaffIdentityRequest(auth, identity);
    const verified = await runVerifiedStaffAuthOperation(
      auth,
      identity,
      { kind: "verify", factorId, challengeId, code: form.code },
      () => auth!.client.auth.mfa.verify({ factorId, challengeId, code: form.code }),
    );
    if (verified.error !== null || typeof verified.data?.access_token !== "string")
      throw new Error("Enrollment verification unconfirmed.");
    const after = await verifyStaffTokenIdentity(auth, verified.data.access_token);
    requireStaffIdentityRequest(auth, after, true);
    if (after.userId !== identity.userId || after.authSessionId !== identity.authSessionId)
      throw new RequestDenied(403);
    identity = after;
    const finished = await changeStaffEnrollment(config, identity, {
      kind: "finish",
      id: current.id,
      version: 4,
      challengeId,
    });
    requireEnrollment(finished, current.id, "verified");
    requireStaffIdentityRequest(auth, identity, true);
    return auth.finish(json(finished));
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    const response = json(
      { state: workflowAttempted ? "unknown" : "denied" },
      workflowAttempted ? 503 : error instanceof RequestDenied ? error.status : 400,
    );
    return auth ? auth.finish(response) : response;
  }
}

/** Inert unsupported methods; HEAD is bodyless and cannot touch Auth/native state. */
export function staffEnrollmentMethodDenied(request: NextRequest) {
  return new NextResponse(request.method === "HEAD" ? null : "Method not allowed.", {
    status: 405,
    headers: { Allow: "GET, POST", "Cache-Control": "no-store" },
  });
}
