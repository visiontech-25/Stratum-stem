import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import {
  accountConfiguration,
  accountJson,
  accountPostContext,
  setAccountCookie,
} from "./account-http";
import { accountCookieName, accountNoStore, type AccountAuthRequest } from "./account-auth-request";
import { accountCredentialConfiguration } from "./account-credential-configuration";
import {
  accountCredentialInput,
  type AccountCredentialInput,
  type AccountCredentialKind,
  type AccountCredentialReply,
} from "./account-credential-contract";
import { AccountRequestDenied, requireAccountHost } from "./account-request-security";
import {
  requireCredentialNetworkAttempt,
  requireCredentialSubjectAttempt,
} from "./account-abuse-control";
import {
  verifyAccountIdentity,
  requireAccountIdentityRequest,
  runVerifiedAccountCredential,
} from "./account-live-identity";

function denial(error: unknown): NextResponse {
  const raw = error instanceof AccountRequestDenied ? error.status : 503;
  const status = [401, 409, 429, 413, 503].includes(raw) ? raw : 400;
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
}
/** Route-selected command, signed CSRF, network quota before Auth and exact UUID quota after verification.
 * Secret form fields stay in this request; denied/unknown responses publish no SDK cookies.
 */
export async function accountCredentialPost(
  request: NextRequest,
  kind: AccountCredentialKind,
): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let acknowledged: AccountCredentialReply | undefined;
  try {
    const forwarding = accountCredentialConfiguration(runtimeEnvironment(), accountConfiguration());
    const context = await accountPostContext(request, ["command"]);
    auth = context.auth;
    auth.suppressAuthCookiePublication();
    let command: AccountCredentialInput;
    try {
      command = accountCredentialInput.parse(JSON.parse(context.form.command ?? ""));
    } catch {
      throw new AccountRequestDenied(400);
    }
    if (command.kind !== kind) throw new AccountRequestDenied(400);
    await requireCredentialNetworkAttempt(context.configuration, context.network, request.signal);
    const identity = await verifyAccountIdentity(auth);
    await requireCredentialSubjectAttempt(
      context.configuration,
      kind === "password" ? "credential_password" : "credential_reauthenticate",
      identity.userId,
      request.signal,
    );
    const actionCookies = request.cookies
      .getAll()
      .filter(
        (cookie) => cookie.name === accountCookieName(context.configuration, "password-action"),
      );
    if (actionCookies.length > 1) throw new AccountRequestDenied(400);
    const result = await runVerifiedAccountCredential(
      auth,
      identity,
      forwarding,
      context.network,
      command,
      actionCookies[0]?.value,
    );
    // Keep even an ambiguous claim reply if later response/cookie preparation fails.
    acknowledged = result.reply;
    const reply = result.reply;
    const status =
      reply.state === "unknown"
        ? 503
        : reply.state === "denied"
          ? (
              {
                session: 401,
                conflict: 409,
                budget: 429,
                validation: 400,
                unavailable: 503,
              } as const
            )[reply.reason]
          : 200;
    const action = result.passwordAction;
    if (
      action &&
      reply.state === "credential" &&
      reply.operation === "reauthenticate" &&
      reply.dispatch === "provider_acknowledged" &&
      reply.receipt === "recorded"
    ) {
      requireAccountIdentityRequest(auth, identity);
      const maxAge = Math.min(600, Math.floor((action.expiresAt - Date.now()) / 1000));
      if (maxAge > 0 && action.expiresAt <= identity.expiresAt) {
        const response = accountJson(
          { ...reply, continuation: { nonce: action.nonce, expiresAt: action.expiresAt } },
          status,
        );
        setAccountCookie(response, context.configuration, "password-action", action.cookie, maxAge);
        return auth.finish(response);
      }
    }
    const response = accountJson(reply, status);
    // Expiry of this action cookie is not Auth revocation or removal of Auth cookies.
    setAccountCookie(response, context.configuration, "password-action", "", 0);
    return auth.finish(response);
  } catch (error) {
    if (acknowledged)
      return accountJson(
        acknowledged,
        acknowledged.state === "unknown"
          ? 503
          : acknowledged.state === "denied"
            ? (
                {
                  session: 401,
                  conflict: 409,
                  budget: 429,
                  validation: 400,
                  unavailable: 503,
                } as const
              )[acknowledged.reason]
            : 200,
      );
    return denial(error);
  } finally {
    // Close failed/preflight clients without preparing another response or publishing cookies.
    auth?.close();
  }
}
/** Explicit rejection, including HEAD/OPTIONS: no body/Auth/cookies or provider work. */
export async function credentialMethodNotAllowed(request: NextRequest): Promise<NextResponse> {
  let response: NextResponse;
  try {
    requireAccountHost(request, accountConfiguration().appOrigin);
    response = accountJson({ state: "denied", reason: "validation" }, 405);
    response.headers.set("Allow", "POST");
  } catch (error) {
    response = denial(error);
  }
  return request.method === "HEAD"
    ? accountNoStore(new NextResponse(null, { status: response.status, headers: response.headers }))
    : response;
}
