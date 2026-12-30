import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";

import { type NextRequest, NextResponse } from "next/server";
import {
  boundedForm,
  newCsrfToken,
  validCsrfToken,
  RequestDenied,
  requireCsrf,
  requireHost,
  requireMutationOrigin,
} from "./request-security";
import { requireStaffAttempt } from "./staff-abuse-control";
import {
  createStaffAuthRequest,
  staffCookieName,
  type StaffAuthRequest,
} from "./staff-auth-request";
import { staffPasswordFields, staffSessionFields, staffTotpFields } from "./staff-form-validation";
import {
  discardNewStaffSession,
  verifyStaffIdentity,
  verifyStaffTokenIdentity,
  requireStaffIdentityRequest,
  requestAuthRevocation,
  requestPreAdmissionAuthRevocation,
} from "./staff-live-identity";
import { listAdmissionTotpFactors, verifyAdmissionTotp, verifySessionStepUp } from "./staff-mfa";
import {
  newStaffOAuthBinding,
  requireStaffOAuthBinding,
  staffCallbackOutcome,
  STAFF_OAUTH_LIFETIME_SECONDS,
} from "./staff-oauth-binding";
import { consumeStaffOAuthFlow } from "./staff-oauth-consumption";
import { requireNoStaffAuthSessionCookies } from "./staff-oauth-pkce";
import {
  requireStaffOAuthContinuation,
  requireStaffOAuthHandoff,
} from "./staff-oauth-continuation";
import { sealStaffOAuthHandoff, STAFF_HANDOFF_LIFETIME_SECONDS } from "./staff-oauth-handoff";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
import {
  admitPrivateStaffSession,
  privateHandleDigest,
  recordPrivateStaffStepUp,
  runPrivateStaffSessionOperation,
} from "./staff-session-database";
import { StaffAuthDispatchFailure } from "./staff-auth-dispatch";
import { parseStaffMfaFailure, type StaffClientCommand } from "./staff-response-contract";

export type StaffPostAction = "password" | "google" | "admit" | "sessions" | "cancel" | "factors";

function configuration(): StaffRuntimeConfiguration {
  const result = readStaffRuntimeConfiguration(runtimeEnvironment());
  if (result.state !== "enabled") throw new RequestDenied(503);
  return result;
}

export function staffRuntimeAvailable(): boolean {
  try {
    return readStaffRuntimeConfiguration(runtimeEnvironment()).state === "enabled";
  } catch {
    return false;
  }
}

function hardenResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-cache, no-store, must-revalidate, max-age=0");
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("Netlify-CDN-Cache-Control", "no-store");
  response.headers.set("Expires", "0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return response;
}

function json(body: object, status = 200) {
  return hardenResponse(NextResponse.json(body, { status }));
}

function denied(error: unknown) {
  const status = error instanceof RequestDenied ? error.status : 503;
  return json(
    {
      ok: false,
      message:
        status === 429
          ? "Too many attempts. Wait before trying again."
          : status === 503
            ? "This operation is unavailable. No success is confirmed."
            : "This request could not be accepted. Check your sign-in or request a new form.",
    },
    status,
  );
}

function setCookie(
  response: NextResponse,
  config: StaffRuntimeConfiguration,
  suffix: string,
  value: string,
  maxAge: number,
) {
  response.cookies.set(staffCookieName(config, suffix), value, {
    path: "/",
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "lax",
    maxAge,
  });
}

function rotateCsrf(response: NextResponse, config: StaffRuntimeConfiguration) {
  const csrf = newCsrfToken(config.csrfSecret);
  setCookie(response, config, "csrf", csrf, 1800);
  return csrf;
}

function privateHandle(request: NextRequest, config: StaffRuntimeConfiguration) {
  const handle = request.cookies.get(staffCookieName(config, "session"))?.value;
  if (!handle) throw new RequestDenied(401);
  privateHandleDigest(handle);
  return handle;
}

/** No Auth/provider call on this GET; only a host-bound, signed anti-CSRF form token. */
export async function staffCsrf(request: NextRequest) {
  try {
    const config = configuration();
    requireHost(request, config.appOrigin);
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none") throw new RequestDenied();
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== config.appOrigin) throw new RequestDenied();
    const existing = request.cookies.get(staffCookieName(config, "csrf"))?.value;
    const csrf =
      existing && validCsrfToken(existing, config.csrfSecret)
        ? existing
        : newCsrfToken(config.csrfSecret);
    // Preparing forms with an existing valid cookie does not rotate that nonce.
    // Initial-cookie and sign-in rotation races still fail closed at the POST.
    // This signed nonce is not an Auth token or private session handle.
    const response = json({ ok: true, csrf });
    setCookie(response, config, "csrf", csrf, 1800);
    return response;
  } catch (error) {
    return denied(error);
  }
}

export async function staffPost(request: NextRequest, action: StaffPostAction) {
  let auth: StaffAuthRequest | undefined;
  let initiationAttempted = false;
  let initiationToken: string | undefined;
  let validatedCommand: StaffClientCommand | undefined;
  // Adapter entry is conservative attempt evidence, not SQL dispatch or settlement.
  let protectedMutationAttempted = false;
  try {
    const config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    const allowed =
      action === "password"
        ? ["csrf", "email", "password", "captcha_token"]
        : action === "admit"
          ? ["csrf", "code", "factor_id"]
          : action === "sessions"
            ? ["csrf", "kind", "session_id", "code", "factor_id"]
            : ["csrf"];
    const form = await boundedForm(request, allowed);
    requireCsrf(
      request.cookies.get(staffCookieName(config, "csrf"))?.value,
      form.csrf ?? "",
      config.csrfSecret,
    );
    if (action === "password" || action === "google") {
      // Refuse even malformed main Auth chunks before constructing an SDK client.
      if (request.cookies.has(staffCookieName(config, "session"))) throw new RequestDenied(409);
      requireNoStaffAuthSessionCookies(request.cookies.getAll(), staffCookieName(config, "auth"));
    }
    auth = createStaffAuthRequest(request, config);

    if (action === "password" || action === "google") {
      // A new login must not abandon an admitted private session or switch its identity.
      await requireStaffAttempt(
        config,
        action,
        action === "password" ? staffPasswordFields(form).email.toLowerCase() : form.csrf,
      );
      const stored = await auth.client.auth.getSession();
      if (
        stored?.error !== null ||
        !stored.data ||
        typeof stored.data !== "object" ||
        Array.isArray(stored.data) ||
        stored.data.session !== null
      )
        throw new RequestDenied(409);
      if (action === "password") {
        // Only after refusing existing sessions; a lost reply supplies no cleanup token.
        initiationAttempted = true;
        const result = await auth.client.auth.signInWithPassword(staffPasswordFields(form));
        if (result.error !== null) throw new RequestDenied(401);
        initiationToken =
          typeof result.data?.session?.access_token === "string"
            ? result.data.session.access_token
            : undefined;
        if (!initiationToken) throw new RequestDenied(401);
        // Verify this operation's acknowledged token, never a later storage snapshot.
        await verifyStaffTokenIdentity(auth, initiationToken);
        const response = json({ ok: true, next: "/mfa" });
        rotateCsrf(response, config);
        return auth.finish(response);
      }
      const result = await auth.client.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${config.appOrigin}/auth/callback`, skipBrowserRedirect: true },
      });
      if (
        result?.error !== null ||
        !result.data ||
        typeof result.data !== "object" ||
        Array.isArray(result.data) ||
        typeof result.data.url !== "string" ||
        !result.data.url ||
        result.data.url.length > 4096 ||
        typeof result.data.flowId !== "string" ||
        !result.data.flowId
      )
        throw new RequestDenied(503);
      const providerUrl = new URL(result.data.url);
      if (
        providerUrl.origin !== config.supabaseUrl ||
        providerUrl.pathname !== "/auth/v1/authorize" ||
        providerUrl.username ||
        providerUrl.password ||
        providerUrl.hash ||
        providerUrl.searchParams.getAll("provider").length !== 1 ||
        providerUrl.searchParams.get("provider") !== "google"
      )
        throw new RequestDenied(503);
      const digest = auth.selectedPkceDigest(result.data.flowId);
      const response = json({ ok: true, providerUrl: providerUrl.href });
      // One outstanding browser flow; superseding it cannot authorize an older callback.
      setCookie(
        response,
        config,
        "oauth",
        newStaffOAuthBinding(result.data.flowId, digest, config, config.csrfSecret),
        STAFF_OAUTH_LIFETIME_SECONDS,
      );
      setCookie(response, config, "oauth-handoff", "", 0);
      return auth.finish(response);
    }

    // Global/shared preflight bounds even invalid-token requests before network work.
    await requireStaffAttempt(
      config,
      action === "admit" || action === "factors" ? "mfa" : "session",
      form.csrf,
    );
    let identity = await verifyStaffIdentity(auth);
    if (action === "factors") {
      validatedCommand = "factors";
      await requireStaffAttempt(config, "mfa", identity.userId);
      const factors = await listAdmissionTotpFactors(auth, identity);
      return auth.finish(json({ ok: true, ...factors }));
    }
    if (action === "cancel") {
      // An admitted handle must use durable SQL logout, not cookie-only cancellation.
      if (request.cookies.has(staffCookieName(config, "session"))) throw new RequestDenied(409);
      const revoked = await requestPreAdmissionAuthRevocation(auth, identity);
      if (!revoked.acknowledged) throw new RequestDenied(503);
      auth.clearAuthCookies();
      const response = json({ ok: true, next: "/login", providerAcknowledged: true });
      setCookie(response, config, "oauth", "", 0);
      rotateCsrf(response, config);
      return auth.finish(response);
    }
    if (action === "admit") {
      if (request.cookies.has(staffCookieName(config, "session"))) throw new RequestDenied(409);
      const { code, factorId } = staffTotpFields(form);
      validatedCommand = "admit";
      await requireStaffAttempt(config, "mfa", identity.userId);
      identity = await verifyAdmissionTotp(auth, identity, code, factorId);
      protectedMutationAttempted = true;
      const admission = await admitPrivateStaffSession(config, identity).catch((error: unknown) => {
        if (error instanceof RequestDenied && error.status === 409) return null;
        throw error;
      });
      if (!admission) return auth.finish(json({ ok: false, state: "sign_in_used" }, 409));
      // Admission resolves after COMMIT and the close attempt. Recheck at issuance,
      // not at the earlier SQL reply, and never publish a zero/negative lifetime.
      requireStaffIdentityRequest(auth, identity, true);
      const maxAge = Math.floor((admission.expiresAt.getTime() - Date.now()) / 1000);
      if (!Number.isSafeInteger(maxAge) || maxAge < 1) throw new RequestDenied(503);
      const response = json({ ok: true, next: "/" });
      setCookie(response, config, "session", admission.handle, maxAge);
      rotateCsrf(response, config);
      return auth.finish(response);
    }

    const handle = privateHandle(request, config);
    const { command, code, factorId } = staffSessionFields(form);
    validatedCommand = command.kind;
    await requireStaffAttempt(config, "session", privateHandleDigest(handle));
    if (command.kind === "list") {
      const projection = await runPrivateStaffSessionOperation(config, identity, handle, command);
      requireStaffIdentityRequest(auth, identity, true);
      return auth.finish(json({ ok: true, projection }));
    }
    // Resolve current private-session ID via the fixed safe projection, not a browser assertion.
    const projection =
      command.kind === "revoke"
        ? await runPrivateStaffSessionOperation(config, identity, handle, { kind: "list" })
        : null;
    const endsCurrent =
      command.kind === "logout" ||
      command.kind === "revoke_all" ||
      (command.kind === "revoke" && projection?.current_session_id === command.sessionId);
    if (command.kind === "revoke" || command.kind === "revoke_all") {
      const proof = await verifySessionStepUp(
        auth,
        identity,
        privateHandleDigest(handle),
        command,
        code!,
        factorId!,
      );
      identity = proof.identity;
      protectedMutationAttempted = true;
      await recordPrivateStaffStepUp(config, proof);
    }
    protectedMutationAttempted = true;
    await runPrivateStaffSessionOperation(config, identity, handle, command);
    // SQL COMMIT has returned. No provider request ever occurs inside its transaction.
    if (!endsCurrent)
      return auth.finish(
        json({
          ok: true,
          privateRevoked: true,
          providerAcknowledged: null,
          message:
            "The selected private session is revoked. No provider-session revocation is claimed.",
        }),
      );
    let acknowledged = false;
    try {
      acknowledged = (
        await requestAuthRevocation(
          auth,
          identity,
          command.kind === "revoke_all" ? "global" : "local",
        )
      ).acknowledged;
    } catch {
      /* Durable private denial is retained; provider success is not claimed. */
    }
    if (acknowledged) auth.clearAuthCookies();
    const response = json({
      ok: true,
      privateRevoked: true,
      providerAcknowledged: acknowledged,
      next: acknowledged ? "/login" : "/mfa",
      message: acknowledged
        ? "Private revocation committed and Auth acknowledged revocation."
        : "Private revocation committed. Auth revocation was not acknowledged; retry Auth sign-out on the MFA screen.",
    });
    setCookie(response, config, "session", "", 0);
    setCookie(response, config, "oauth", "", 0);
    rotateCsrf(response, config);
    return auth.finish(response);
  } catch (error) {
    if (auth && error instanceof StaffAuthDispatchFailure) {
      // Suppression is not provider rollback, Auth expiry or session revocation.
      auth.suppressAuthCookiePublication();
      if (validatedCommand !== undefined && !protectedMutationAttempted) {
        const receipt = parseStaffMfaFailure(validatedCommand, {
          ok: false,
          state: "mfa_unconfirmed",
          command: validatedCommand,
          operation: error.operation,
          dispatch: error.dispatch,
          protectedMutation: "not_attempted",
          authCookiePublication: "suppressed",
        });
        if (receipt) return auth.finish(json(receipt, 503));
      }
    }
    if (auth && initiationAttempted) await discardNewStaffSession(auth, initiationToken);
    const response = denied(error);
    return auth ? auth.finish(response) : response;
  }
}

/** Protocol GET stages a credential handoff only; no SDK, provider or shared-store work. */
export async function staffCallback(request: NextRequest) {
  try {
    const config = configuration();
    requireHost(request, config.appOrigin);
    if (request.signal.aborted) throw new RequestDenied(400);
    const outcome = staffCallbackOutcome(new URL(request.url));
    if (outcome.kind === "provider-error") {
      if (outcome.flowId !== undefined)
        requireStaffOAuthContinuation(request.cookies.getAll(), config, outcome.flowId);
      // Even an unbound error may only deny: never clear or overwrite another flow.
      return denied(new RequestDenied(401));
    }
    const { code, flowId } = outcome;
    const binding = requireStaffOAuthContinuation(request.cookies.getAll(), config, flowId);
    const handoff = sealStaffOAuthHandoff({ code, flowId, binding }, config, config.csrfSecret);
    const response = hardenResponse(
      NextResponse.redirect(new URL("/auth/continue", config.appOrigin), 303),
    );
    setCookie(response, config, "oauth-handoff", handoff, STAFF_HANDOFF_LIFETIME_SECONDS);
    return response;
  } catch (error) {
    return denied(error);
  }
}

/** Explicit browser command owns the claim and selected-flow exchange, never page rendering. */
export async function staffComplete(request: NextRequest) {
  let auth: StaffAuthRequest | undefined;
  let exchangeAttempted = false;
  let producedToken: string | undefined;
  let config: StaffRuntimeConfiguration | undefined;
  try {
    config = configuration();
    requireMutationOrigin(request, config.appOrigin);
    if (new URL(request.url).search) throw new RequestDenied(400);
    const form = await boundedForm(request, ["csrf", "selector"]);
    requireCsrf(
      request.cookies.get(staffCookieName(config, "csrf"))?.value,
      form.csrf ?? "",
      config.csrfSecret,
    );
    const selector = form.selector ?? "";
    const incoming = request.cookies.getAll();
    const handoff = requireStaffOAuthHandoff(incoming, config, selector);
    const fresh = () => {
      if (request.signal.aborted) throw new RequestDenied(400);
      const current = requireStaffOAuthHandoff(incoming, config!, selector);
      if (
        current.binding !== handoff.binding ||
        current.flowId !== handoff.flowId ||
        current.code !== handoff.code
      )
        throw new RequestDenied(400);
    };
    fresh();
    await requireStaffAttempt(config, "callback", handoff.flowId);
    fresh();
    // Lost acknowledgement burns any accepted claim. No release or repeated exchange.
    await consumeStaffOAuthFlow(config, handoff.binding, handoff.flowId);
    fresh();
    auth = createStaffAuthRequest(request, config);
    const stored = await auth.client.auth.getSession();
    fresh();
    if (
      stored?.error !== null ||
      !stored.data ||
      typeof stored.data !== "object" ||
      Array.isArray(stored.data) ||
      stored.data.session !== null
    )
      throw new RequestDenied(409);
    const bound = requireStaffOAuthBinding(
      handoff.binding,
      handoff.flowId,
      config,
      config.csrfSecret,
    );
    if (auth.selectedPkceDigest(handoff.flowId) !== bound.pkceDigest) throw new RequestDenied(400);
    fresh();
    auth.requireUsable();
    exchangeAttempted = true;
    const exchanged = await auth.client.auth.exchangeCodeForSession(handoff.code, {
      flowId: handoff.flowId,
    });
    if (exchanged?.error !== null) throw new RequestDenied(401);
    // Only this operation's acknowledged success selects identity and cleanup authority.
    producedToken =
      typeof exchanged.data?.session?.access_token === "string"
        ? exchanged.data.session.access_token
        : undefined;
    if (!producedToken) throw new RequestDenied(401);
    fresh();
    const identity = await verifyStaffTokenIdentity(auth, producedToken);
    fresh();
    requireStaffIdentityRequest(auth, identity);
    const response = json({ ok: true, next: "/mfa" });
    setCookie(response, config, "oauth", "", 0);
    setCookie(response, config, "oauth-handoff", "", 0);
    rotateCsrf(response, config);
    return auth.finish(response);
  } catch (error) {
    // Pre-exchange denials publish no pending SDK writes and mutate no flow cookie.
    if (!exchangeAttempted) {
      auth?.suppressAuthCookiePublication();
      return auth ? auth.finish(denied(error)) : denied(error);
    }
    if (auth) await discardNewStaffSession(auth, producedToken);
    const response = denied(error);
    if (config) {
      setCookie(response, config, "oauth", "", 0);
      setCookie(response, config, "oauth-handoff", "", 0);
    }
    return auth ? auth.finish(response) : response;
  }
}
