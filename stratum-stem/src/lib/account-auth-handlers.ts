import "server-only";

import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  accountPostContext,
  accountJson,
  accountDenial,
  accountConfiguration,
  setAccountCookie,
} from "./account-http";
import {
  accountCookieName,
  accountNoStore,
  createAccountAuthRequest,
  type AccountAuthRequest,
} from "./account-auth-request";
import { AccountRequestDenied, requireAccountHost } from "./account-request-security";
import {
  accountPasswordFields,
  accountSignupFields,
  accountResendFields,
} from "./account-form-validation";
import { ACCOUNT_RESEND_MESSAGE } from "./account-response-contract";
import { requireAccountAttempt } from "./account-abuse-control";
import { requireAccountCaptcha } from "./account-captcha";
import {
  verifyAccountIdentity,
  verifyAccountTokenIdentity,
  requireAccountIdentityRequest,
  discardNewAccountSession,
  revokeVerifiedAccountSession,
} from "./account-live-identity";
import {
  accountCallbackOutcome,
  newAccountBinding,
  requireAccountBinding,
  requireAccountGoogleUrl,
} from "./account-oauth-binding";
import { fenceAccountSession, requireUnfencedAccountSession } from "./account-session-fence";
import { openAccountHandoff, sealAccountHandoff } from "./account-callback-handoff";

function noIdentitySwitch(auth: AccountAuthRequest): void {
  if (auth.hasSessionCookies) throw new AccountRequestDenied(409);
}

async function failedNewSession(
  auth: AccountAuthRequest,
  token: string | undefined,
): Promise<NextResponse> {
  // Only an error-free operation's returned token may authorize cleanup.
  // A missing/lost reply must never fall back to cookies or getSession().
  const acknowledged = await discardNewAccountSession(auth, token);
  const response = accountJson(
    {
      error: "Account access could not be completed.",
      cleanup: token && acknowledged ? "provider_acknowledged" : "unknown",
    },
    503,
  );
  setAccountCookie(response, auth.configuration, "binding", "", 0);
  setAccountCookie(response, auth.configuration, "handoff", "", 0);
  return auth.finish(response);
}

export async function accountPassword(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let attempted = false;
  let token: string | undefined;
  try {
    const context = await accountPostContext(request, ["email", "password", "auth_captcha"]);
    auth = context.auth;
    noIdentitySwitch(auth);
    const fields = accountPasswordFields(context.form);
    await requireAccountAttempt(
      context.configuration,
      "password",
      context.network,
      fields.email.toLowerCase(),
    );
    auth.clearAuthCookies();
    attempted = true;
    const result = await auth.client.auth.signInWithPassword({
      email: fields.email,
      password: fields.password,
      options: { captchaToken: fields.auth_captcha },
    });
    token =
      result.error === null &&
      typeof result.data.session?.access_token === "string" &&
      result.data.session.access_token.length > 0
        ? result.data.session.access_token
        : undefined;
    if (result.error || !token) throw new AccountRequestDenied(401);
    // Validate the acknowledged operation token, never a later SDK storage snapshot.
    const identity = await verifyAccountTokenIdentity(auth, token);
    await requireUnfencedAccountSession(context.configuration, identity);
    // Shared-store acknowledgement does not extend identity lifetime or request authority.
    requireAccountIdentityRequest(auth, identity);
    const response = accountJson({ state: "identity_verified", next: "/account" });
    setAccountCookie(response, context.configuration, "binding", "", 0);
    setAccountCookie(response, context.configuration, "handoff", "", 0);
    return auth.finish(response);
  } catch (error) {
    if (auth && attempted) {
      if (token || !(error instanceof AccountRequestDenied && error.status === 401))
        return failedNewSession(auth, token);
      auth.clearAuthCookies();
      const response = accountDenial(error);
      setAccountCookie(response, auth.configuration, "binding", "", 0);
      setAccountCookie(response, auth.configuration, "handoff", "", 0);
      return auth.finish(response);
    }
    return accountDenial(error);
  }
}

/** Creates a confirmation-required Auth identity, with an optional untrusted display name.
 * @param request Same-origin bounded signup POST with CSRF and separate application/Auth challenges.
 * @returns Generic confirmation acknowledgement, or a guarded denial/unknown cleanup result.
 * Customer eligibility, terms and staff authority are never inferred from signup metadata.
 */
export async function accountSignup(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let attempted = false;
  let token: string | undefined;
  try {
    const context = await accountPostContext(request, [
      "email",
      "password",
      "full_name",
      "captcha",
      "auth_captcha",
    ]);
    auth = context.auth;
    noIdentitySwitch(auth);
    const fields = accountSignupFields(context.form);
    await requireAccountAttempt(
      context.configuration,
      "signup",
      context.network,
      fields.email.toLowerCase(),
    );
    await requireAccountCaptcha(
      context.configuration,
      fields.captcha,
      "account_signup",
      context.form.csrf,
      context.network,
    );
    const binding = newAccountBinding("signup", context.configuration.csrfSecret);
    const callback = new URL("/auth/callback", context.configuration.appOrigin);
    callback.searchParams.set("binding", binding.nonce);
    auth.clearAuthCookies();
    attempted = true;
    const result = await auth.client.auth.signUp({
      email: fields.email,
      password: fields.password,
      options: {
        emailRedirectTo: callback.href,
        captchaToken: fields.auth_captcha,
        ...(fields.full_name === undefined ? {} : { data: { full_name: fields.full_name } }),
      },
    });
    token =
      result.error === null &&
      typeof result.data.session?.access_token === "string" &&
      result.data.session.access_token.length > 0
        ? result.data.session.access_token
        : undefined;
    // Confirmation is mandatory: a session here is a hosted-configuration breach, not onboarding success.
    if (result.data.session) return failedNewSession(auth, token);
    // Existing/nonexistent email and provider rejection share one response. No user object is exposed.
    if (result.error) auth.clearAuthCookies();
    const response = accountJson(
      {
        state: "confirmation_requested",
        message:
          "If signup can proceed, use the confirmation email in this browser within ten minutes. No customer account or terms acceptance has been created.",
      },
      202,
    );
    setAccountCookie(response, context.configuration, "binding", binding.cookie);
    setAccountCookie(response, context.configuration, "handoff", "", 0);
    return auth.finish(response);
  } catch (error) {
    if (auth && attempted) return failedNewSession(auth, token);
    return accountDenial(error);
  }
}

export async function accountResend(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let attempted = false;
  let token: string | undefined;
  try {
    const context = await accountPostContext(request, ["email", "captcha", "auth_captcha"]);
    auth = context.auth;
    noIdentitySwitch(auth);
    const fields = accountResendFields(context.form);
    // Signup and resend share the subject quota: switching endpoints cannot double email attempts.
    await requireAccountAttempt(
      context.configuration,
      "signup",
      context.network,
      fields.email.toLowerCase(),
    );
    await requireAccountCaptcha(
      context.configuration,
      fields.captcha,
      "account_resend",
      context.form.csrf,
      context.network,
    );
    const binding = newAccountBinding("signup", context.configuration.csrfSecret);
    const callback = new URL("/auth/callback", context.configuration.appOrigin);
    callback.searchParams.set("binding", binding.nonce);
    auth.clearAuthCookies();
    attempted = true;
    const result = await auth.client.auth.resend({
      type: "signup",
      email: fields.email,
      options: { emailRedirectTo: callback.href, captchaToken: fields.auth_captcha },
    });
    // The SDK declares resend.session as null; validate any unexpected runtime session before cleanup.
    const returnedSession: unknown = result.data.session;
    token =
      result.error === null &&
      returnedSession !== null &&
      typeof returnedSession === "object" &&
      "access_token" in returnedSession &&
      typeof returnedSession.access_token === "string" &&
      returnedSession.access_token.length > 0
        ? returnedSession.access_token
        : undefined;
    if (result.data.session) return failedNewSession(auth, token);
    // Ordinary provider rejection and acceptance are indistinguishable; neither proves delivery.
    if (result.error) auth.clearAuthCookies();
    const response = accountJson(
      { state: "confirmation_requested", message: ACCOUNT_RESEND_MESSAGE },
      202,
    );
    setAccountCookie(response, context.configuration, "binding", binding.cookie);
    setAccountCookie(response, context.configuration, "handoff", "", 0);
    return auth.finish(response);
  } catch (error) {
    if (auth && attempted) return failedNewSession(auth, token);
    return accountDenial(error);
  }
}

export async function accountGoogle(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let prepared = false;
  try {
    const context = await accountPostContext(request, ["captcha"]);
    auth = context.auth;
    noIdentitySwitch(auth);
    await requireAccountAttempt(context.configuration, "google", context.network, context.network);
    await requireAccountCaptcha(
      context.configuration,
      context.form.captcha ?? "",
      "account_google",
      context.form.csrf,
      context.network,
    );
    const nonce = randomBytes(32).toString("base64url");
    const callback = new URL("/auth/callback", context.configuration.appOrigin);
    callback.searchParams.set("binding", nonce);
    auth.clearAuthCookies();
    prepared = true;
    const result = await auth.client.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: callback.href, skipBrowserRedirect: true },
    });
    if (result.error || !result.data.url || !result.data.flowId)
      throw new AccountRequestDenied(503);
    const binding = newAccountBinding(
      "google",
      context.configuration.csrfSecret,
      result.data.flowId,
      Date.now(),
      nonce,
    );
    const boundCallback = new URL(callback);
    boundCallback.searchParams.set("sb_flow_id", result.data.flowId);
    const destination = requireAccountGoogleUrl(
      result.data.url,
      context.configuration.supabaseUrl,
      boundCallback.href,
    );
    const response = accountJson({ state: "provider_redirect", url: destination });
    setAccountCookie(response, context.configuration, "binding", binding.cookie);
    setAccountCookie(response, context.configuration, "handoff", "", 0);
    return auth.finish(response);
  } catch (error) {
    if (auth && prepared) {
      auth.clearAuthCookies();
      const response = accountDenial(error);
      setAccountCookie(response, auth.configuration, "binding", "", 0);
      setAccountCookie(response, auth.configuration, "handoff", "", 0);
      return auth.finish(response);
    }
    return accountDenial(error);
  }
}

/** GET stages browser-bound parameters only. No Auth, Redis or identity mutation occurs here. */
export async function accountCallbackStage(request: NextRequest): Promise<NextResponse> {
  try {
    const configuration = accountConfiguration();
    requireAccountHost(request, configuration.appOrigin);
    if (request.method !== "GET") throw new AccountRequestDenied(405);
    const outcome = accountCallbackOutcome(new URL(request.url));
    if (outcome.kind === "provider-error") {
      if (outcome.bound)
        requireAccountBinding(
          request.cookies.get(accountCookieName(configuration, "binding"))?.value,
          outcome.bound.binding,
          outcome.bound.flowId,
          configuration.csrfSecret,
        );
      // Leave existing Auth/binding/handoff cookies and any shared claims untouched.
      // An untrusted failure GET is not authority to finish, revoke or stage a flow.
      return accountDenial(new AccountRequestDenied(401));
    }
    const parameters = { code: outcome.code, flowId: outcome.flowId, binding: outcome.binding };
    requireAccountBinding(
      request.cookies.get(accountCookieName(configuration, "binding"))?.value,
      parameters.binding,
      parameters.flowId,
      configuration.csrfSecret,
    );
    const auth = createAccountAuthRequest(request, configuration);
    noIdentitySwitch(auth);
    const handoff = sealAccountHandoff(
      parameters,
      configuration.csrfSecret,
      configuration.appOrigin,
    );
    // The code stays out of the HTML, JSON and Location. Ingress must separately redact callback queries.
    const response = accountNoStore(
      NextResponse.redirect(new URL("/auth/continue", configuration.appOrigin), 303),
    );
    setAccountCookie(response, configuration, "handoff", handoff, 120);
    return response;
  } catch (error) {
    // Never echo provider query/error text or erase an unrelated flow after a hostile GET.
    return accountDenial(error);
  }
}

/** Explicit CSRF-protected POST exchanges only a server-sealed handoff, never browser form codes. */
export async function accountCallback(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let attempted = false;
  let token: string | undefined;
  let recoveryReply = false;
  try {
    const context = await accountPostContext(request, []);
    auth = context.auth;
    noIdentitySwitch(auth);
    // Keep the original server-owned cookie values across the shared-store wait.
    const handoff = request.cookies.get(accountCookieName(context.configuration, "handoff"))?.value;
    const binding = request.cookies.get(accountCookieName(context.configuration, "binding"))?.value;
    const parameters = openAccountHandoff(
      handoff,
      context.configuration.csrfSecret,
      context.configuration.appOrigin,
    );
    requireAccountBinding(
      binding,
      parameters.binding,
      parameters.flowId,
      context.configuration.csrfSecret,
    );
    // Claim once before exchanging: an uncertain response must not permit automatic exchange retries.
    await requireAccountAttempt(
      context.configuration,
      "callback",
      context.network,
      parameters.binding,
      parameters.binding,
    );
    // An acknowledged claim does not extend either lifetime. Denial never releases the claim.
    const exchangeTime = Date.now();
    const freshParameters = openAccountHandoff(
      handoff,
      context.configuration.csrfSecret,
      context.configuration.appOrigin,
      exchangeTime,
    );
    requireAccountBinding(
      binding,
      freshParameters.binding,
      freshParameters.flowId,
      context.configuration.csrfSecret,
      exchangeTime,
    );
    attempted = true;
    const result = await auth.client.auth.exchangeCodeForSession(freshParameters.code, {
      flowId: freshParameters.flowId,
    });
    // Installed auth-js returns redirectType at runtime but omits it from AuthTokenResponse.
    if (!("redirectType" in result.data)) throw new AccountRequestDenied(401);
    recoveryReply = result.data.redirectType === "recovery";
    if (recoveryReply) {
      // A recovery verifier must never become login admission or pre-denial provider cleanup.
      auth.suppressAuthCookiePublication();
      throw new AccountRequestDenied(401);
    }
    token =
      result.error === null &&
      typeof result.data.session?.access_token === "string" &&
      result.data.session.access_token.length > 0
        ? result.data.session.access_token
        : undefined;
    if (result.error || !token) throw new AccountRequestDenied(401);
    // Validate the acknowledged operation token, never a later SDK storage snapshot.
    const identity = await verifyAccountTokenIdentity(auth, token);
    await requireUnfencedAccountSession(context.configuration, identity);
    // Shared-store acknowledgement does not extend identity lifetime or request authority.
    requireAccountIdentityRequest(auth, identity);
    const response = accountJson({ state: "identity_verified", next: "/account" });
    setAccountCookie(response, context.configuration, "binding", "", 0);
    setAccountCookie(response, context.configuration, "handoff", "", 0);
    return auth.finish(response);
  } catch (error) {
    if (auth && recoveryReply) {
      auth.suppressAuthCookiePublication();
      return auth.finish(
        accountJson({ error: "Account access could not be completed.", cleanup: "unknown" }, 503),
      );
    }
    if (auth && attempted) return failedNewSession(auth, token);
    if (auth && !auth.hasSessionCookies) {
      const response = accountDenial(error);
      setAccountCookie(response, auth.configuration, "handoff", "", 0);
      return auth.finish(response);
    }
    return accountDenial(error);
  }
}

/** Explicit identity-only check. No customer records, onboarding or membership authority. */
export async function accountSession(request: NextRequest): Promise<NextResponse> {
  try {
    const context = await accountPostContext(request, []);
    // Bound untrusted callers before any provider identity lookup. The network is server-selected.
    await requireAccountAttempt(context.configuration, "session", context.network, context.network);
    const identity = await verifyAccountIdentity(context.auth);
    requireAccountIdentityRequest(context.auth, identity);
    await requireUnfencedAccountSession(context.configuration, identity);
    // Neither quota nor fence acknowledgement extends the exact-token identity's lifetime.
    requireAccountIdentityRequest(context.auth, identity);
    return context.auth.finish(
      accountJson({
        state: "session_checked",
        assurance: identity.assurance,
        expiresAt: identity.expiresAt,
      }),
    );
  } catch (error) {
    // A denied check must not publish pending SDK refresh cookies or infer sign-out.
    return accountDenial(error);
  }
}

export async function accountLogout(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let fenced = false;
  try {
    const context = await accountPostContext(request, []);
    auth = context.auth;
    // A retry can verify an already fenced identity for provider cleanup, but never access owned data.
    const identity = await verifyAccountIdentity(auth);
    await requireAccountAttempt(
      context.configuration,
      "logout",
      context.network,
      identity.authSessionId,
    );
    requireAccountIdentityRequest(auth, identity);
    await fenceAccountSession(context.configuration, identity);
    fenced = true;
    const acknowledged = await revokeVerifiedAccountSession(auth, identity);
    if (!acknowledged) throw new AccountRequestDenied(503);
    auth.clearAuthCookies();
    const response = accountJson({
      state: "signed_out",
      sessionDenied: true,
      provider: "acknowledged",
      next: "/login",
    });
    setAccountCookie(response, context.configuration, "binding", "", 0);
    setAccountCookie(response, context.configuration, "handoff", "", 0);
    setAccountCookie(response, context.configuration, "csrf", "", 0);
    return auth.finish(response);
  } catch (error) {
    // Retain the host-only credential for an explicit provider-cleanup retry. Shared BFF denial remains.
    if (auth && fenced)
      return auth.finish(
        accountJson(
          {
            error: "Session access is denied, but provider logout is not confirmed.",
            sessionDenied: true,
            provider: "unknown",
          },
          503,
        ),
      );
    return accountDenial(error);
  }
}

/** Optional capability status only: no Auth request, personal data or configuration values. */
export async function accountAvailability(request: NextRequest): Promise<NextResponse> {
  try {
    const configuration = accountConfiguration();
    requireAccountHost(request, configuration.appOrigin);
    return accountJson({ state: "authoring", customerOnboarding: false });
  } catch (error) {
    return accountDenial(error);
  }
}
