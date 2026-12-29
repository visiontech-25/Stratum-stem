import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import {
  accountConfiguration,
  accountDenial,
  accountJson,
  accountMethodNotAllowed,
  accountPostContext,
  setAccountCookie,
} from "./account-http";
import {
  accountNoStore,
  accountUniqueCookie,
  createAccountAuthRequest,
  type AccountAuthRequest,
} from "./account-auth-request";
import { AccountRequestDenied, requireAccountHost } from "./account-request-security";
import { accountResendFields } from "./account-form-validation";
import { requireAccountAttempt, requireCredentialSubjectAttempt } from "./account-abuse-control";
import { requireAccountCaptcha } from "./account-captcha";
import {
  accountCallbackOutcome,
  newAccountRecoveryBinding,
  requireAccountRecoveryBinding,
} from "./account-oauth-binding";
import { openAccountHandoff, sealAccountHandoff } from "./account-callback-handoff";
import {
  exchangeVerifiedAccountRecovery,
  runVerifiedAccountCredential,
} from "./account-live-identity";
import { accountRecoveryConfiguration } from "./account-recovery-configuration";
import {
  ACCOUNT_RECOVERY_MESSAGE,
  accountRecoveryPassword,
  type AccountRecoveryReply,
} from "./account-recovery-contract";

/** Requests recovery delivery only, with two distinct CAPTCHA consumers and no identity lookup.
 * Provider refusal and acceptance receive the same generic response; delivery is never asserted.
 * @returns A no-store generic receipt, not a recovered session or password change.
 */
export async function accountRecoveryRequest(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  try {
    accountRecoveryConfiguration(runtimeEnvironment(), accountConfiguration());
    const context = await accountPostContext(request, ["email", "captcha", "auth_captcha"]);
    auth = context.auth;
    if (auth.hasSessionCookies) throw new AccountRequestDenied(409);
    const fields = accountResendFields(context.form);
    await requireAccountAttempt(
      context.configuration,
      "recover",
      context.network,
      fields.email.toLowerCase(),
      undefined,
      request.signal,
    );
    await requireAccountCaptcha(
      context.configuration,
      fields.captcha,
      "account_recover",
      context.form.csrf,
      context.network,
    );
    if (request.signal.aborted) throw new AccountRequestDenied(401);
    const binding = newAccountRecoveryBinding(
      fields.email,
      context.configuration.csrfSecret,
      context.configuration.appOrigin,
    );
    const callback = new URL("/auth/recovery/callback", context.configuration.appOrigin);
    callback.searchParams.set("binding", binding.nonce);
    // SDK owns the selected PKCE verifier. Do not manufacture or read its storage keys.
    const result = await auth.client.auth.resetPasswordForEmail(fields.email, {
      redirectTo: callback.href,
      captchaToken: fields.auth_captcha,
    });
    if (result.error) {
      auth.clearAuthCookies();
      auth.suppressAuthCookiePublication();
    }
    const response = accountJson(
      { state: "recovery_requested", message: ACCOUNT_RECOVERY_MESSAGE },
      202,
    );
    if (result.error === null && !request.signal.aborted)
      setAccountCookie(response, context.configuration, "recovery-binding", binding.cookie);
    return auth.finish(response);
  } catch (error) {
    return accountDenial(error);
  } finally {
    auth?.close();
  }
}

/** GET only stages an encrypted selected-flow handoff. It never exchanges or changes credentials.
 * @returns A fixed local redirect without Auth codes, identity or secret fields in HTML/Location.
 */
export async function accountRecoveryStage(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  try {
    const configuration = accountConfiguration();
    accountRecoveryConfiguration(runtimeEnvironment(), configuration);
    requireAccountHost(request, configuration.appOrigin);
    if (request.method !== "GET") throw new AccountRequestDenied(405);
    const outcome = accountCallbackOutcome(new URL(request.url));
    if (outcome.kind !== "stage") throw new AccountRequestDenied(401);
    requireAccountRecoveryBinding(
      accountUniqueCookie(request, configuration, "recovery-binding"),
      outcome.binding,
      configuration.csrfSecret,
      configuration.appOrigin,
    );
    auth = createAccountAuthRequest(request, configuration);
    if (auth.hasSessionCookies) throw new AccountRequestDenied(409);
    const handoff = sealAccountHandoff(
      { code: outcome.code, flowId: outcome.flowId, binding: outcome.binding },
      configuration.csrfSecret,
      configuration.appOrigin,
    );
    const response = accountNoStore(
      NextResponse.redirect(new URL("/reset-password", configuration.appOrigin), 303),
    );
    setAccountCookie(response, configuration, "recovery-handoff", handoff, 120);
    return response;
  } catch (error) {
    return accountDenial(error);
  } finally {
    auth?.close();
  }
}

/** Explicit recovery completion: signed CSRF, selected exchange, same UUID and one password claim.
 * No recovered login cookies are published. SQL denial precedes guarded password dispatch.
 * @returns Distinct exchange/claim/dispatch/receipt/cleanup evidence, never a settlement promise.
 */
export async function accountRecoveryComplete(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let attempted = false;
  let retained: AccountRecoveryReply | undefined;
  try {
    const forwarding = accountRecoveryConfiguration(runtimeEnvironment(), accountConfiguration());
    const context = await accountPostContext(request, ["command"]);
    auth = context.auth;
    if (auth.hasSessionCookies) throw new AccountRequestDenied(409);
    let command: ReturnType<typeof accountRecoveryPassword.parse>;
    try {
      command = accountRecoveryPassword.parse(JSON.parse(context.form.command ?? ""));
    } catch {
      throw new AccountRequestDenied(400);
    }
    const handoff = openAccountHandoff(
      accountUniqueCookie(request, context.configuration, "recovery-handoff"),
      context.configuration.csrfSecret,
      context.configuration.appOrigin,
    );
    requireAccountRecoveryBinding(
      accountUniqueCookie(request, context.configuration, "recovery-binding"),
      handoff.binding,
      context.configuration.csrfSecret,
      context.configuration.appOrigin,
    );
    // After this point exchange is potentially attempted; never report a definite provider rollback.
    attempted = true;
    const identity = await exchangeVerifiedAccountRecovery(auth, context.network);
    auth.suppressAuthCookiePublication();
    await requireCredentialSubjectAttempt(
      context.configuration,
      "credential_password",
      identity.userId,
      request.signal,
    );
    const result = await runVerifiedAccountCredential(auth, identity, forwarding, context.network, {
      kind: "recovery_password",
      ...command,
    });
    retained = result.reply;
    const status =
      retained.state === "unknown"
        ? 503
        : retained.state === "denied"
          ? (
              {
                session: 401,
                conflict: 409,
                budget: 429,
                validation: 400,
                unavailable: 503,
              } as const
            )[retained.reason]
          : 200;
    const response = accountJson(retained, status);
    setAccountCookie(response, context.configuration, "recovery-handoff", "", 0);
    setAccountCookie(response, context.configuration, "recovery-binding", "", 0);
    return auth.finish(response);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (retained)
      return accountJson(
        retained,
        retained.state === "credential"
          ? 200
          : retained.state === "denied"
            ? (
                {
                  session: 401,
                  conflict: 409,
                  budget: 429,
                  validation: 400,
                  unavailable: 503,
                } as const
              )[retained.reason]
            : 503,
      );
    if (attempted)
      return accountJson(
        { state: "recovery_unknown", exchange: "unknown", password: "not_attempted" },
        503,
      );
    const response = accountDenial(error);
    const status = [400, 401, 409, 413, 429, 503].includes(response.status) ? response.status : 400;
    return accountJson(
      {
        state: "denied",
        reason:
          status === 401
            ? "session"
            : status === 409
              ? "conflict"
              : status === 429
                ? "budget"
                : status === 503
                  ? "unavailable"
                  : "validation",
      },
      status,
    );
  } finally {
    auth?.close();
  }
}

/** Rejects unsupported methods without recovery/cookie/provider work. HEAD has no response body. */
export async function accountRecoveryMethodNotAllowed(
  request: NextRequest,
  allow = "POST",
): Promise<NextResponse> {
  return accountMethodNotAllowed(request, allow);
}
