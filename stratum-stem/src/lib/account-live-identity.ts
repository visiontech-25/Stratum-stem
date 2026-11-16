import "server-only";

import type { AccountAuthRequest } from "./account-auth-request";
import { AccountRequestDenied, accountBodyBytes } from "./account-request-security";
import { isIP } from "node:net";
import {
  customerCommand,
  validateCustomerReply,
  type CustomerCommand,
  type CustomerWireReply,
} from "./customer-contract";
import type { CustomerForwardingConfiguration } from "./customer-forwarding-configuration";
import { fenceAccountSession, requireUnfencedAccountSession } from "./account-session-fence";
import {
  validateAccountIdentity,
  type VerifiedAccountIdentity,
} from "./account-identity-validation";
import {
  accountCredentialInput,
  type AccountCredentialInput,
  type AccountCredentialReply,
} from "./account-credential-contract";
import {
  accountCredentialBackendReply,
  type AccountCredentialClaim,
} from "./account-credential-authority-contract";
import type { AccountCredentialConfiguration } from "./account-credential-configuration";
import { AccountCredentialDispatchFailure } from "./account-credential-dispatch";
import { createHmac } from "node:crypto";
import {
  newAccountPasswordBinding,
  requireAccountPasswordBinding,
  accountRecoveryRecipientDigest,
  requireAccountRecoveryBinding,
} from "./account-oauth-binding";
import { openAccountHandoff } from "./account-callback-handoff";
import { accountUniqueCookie } from "./account-auth-request";
import { consumeAccountPasswordAction, requireAccountAttempt } from "./account-abuse-control";
import {
  paymentCommand,
  validatePaymentReply,
  type PaymentCommand,
  type PaymentReply,
} from "./payment-contract";
import type { PaymentForwardingConfiguration } from "./payment-forwarding-configuration";
import {
  checkoutCommand,
  validateCheckoutReply,
  type CheckoutCommand,
  type CheckoutReply,
} from "./checkout-contract";

const verifiedTokens = new WeakMap<object, { token: string; auth: AccountAuthRequest }>();
const recoveryIdentities = new WeakMap<
  VerifiedAccountIdentity,
  { auth: AccountAuthRequest; expiresAt: number }
>();

/** getSession is an untrusted token source, never the identity decision. */
export async function verifyAccountIdentity(
  auth: AccountAuthRequest,
): Promise<VerifiedAccountIdentity> {
  auth.requireUsable();
  if (auth.request.signal.aborted) throw new AccountRequestDenied(401);
  const stored = await auth.client.auth.getSession();
  if (auth.request.signal.aborted) throw new AccountRequestDenied(401);
  const token = stored.data?.session?.access_token;
  if (stored.error !== null) throw new AccountRequestDenied(401);
  return verifyAccountTokenIdentity(auth, token);
}

/** Validate this request's exact operation-acknowledged token, or its captured stored candidate.
 * Never substitute SDK storage or trust the operation's returned user metadata.
 * This establishes identity only; onboarding, legal acceptance and fences remain separate.
 */
export async function verifyAccountTokenIdentity(
  auth: AccountAuthRequest,
  token: unknown,
): Promise<VerifiedAccountIdentity> {
  auth.requireUsable();
  if (auth.request.signal.aborted || typeof token !== "string" || token.length === 0)
    throw new AccountRequestDenied(401);
  const signed = await auth.client.auth.getClaims(token);
  if (auth.request.signal.aborted || signed.error !== null || !signed.data)
    throw new AccountRequestDenied(401);
  const live = await auth.client.auth.getUser(token);
  if (auth.request.signal.aborted || live.error !== null || !live.data?.user)
    throw new AccountRequestDenied(401);
  const identity = Object.freeze(
    validateAccountIdentity(signed.data.claims, live.data.user, auth.configuration.supabaseUrl),
  );
  auth.requireUsable();
  verifiedTokens.set(identity, { token, auth });
  return identity;
}

/** Only the exact identity object verified on this request may authorize later work.
 * An awaited provider/store operation cannot extend the captured token's lifetime.
 */
export function requireAccountIdentityRequest(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
): void {
  auth.requireUsable();
  const association = verifiedTokens.get(identity);
  if (
    !association ||
    association.auth !== auth ||
    auth.request.signal.aborted ||
    identity.expiresAt <= Date.now()
  )
    throw new AccountRequestDenied(401);
}

/** Exchanges only the sealed recovery handoff's selected PKCE flow, without publishing a session.
 * @returns The same provider-issued UUID's request-bound identity; the bearer stays private here.
 * @throws AccountRequestDenied on an existing session, wrong flow/purpose/recipient, replay or expiry.
 * Recovery recipient matching is action consistency only, never an email-to-UUID authority lookup.
 */
export async function exchangeVerifiedAccountRecovery(
  auth: AccountAuthRequest,
  network: string,
): Promise<VerifiedAccountIdentity> {
  if (auth.hasSessionCookies) throw new AccountRequestDenied(409);
  const configuration = auth.configuration;
  const handoff = accountUniqueCookie(auth.request, configuration, "recovery-handoff");
  const binding = accountUniqueCookie(auth.request, configuration, "recovery-binding");
  const parameters = openAccountHandoff(handoff, configuration.csrfSecret, configuration.appOrigin);
  requireAccountRecoveryBinding(
    binding,
    parameters.binding,
    configuration.csrfSecret,
    configuration.appOrigin,
  );
  await requireAccountAttempt(
    configuration,
    "callback",
    network,
    parameters.binding,
    parameters.binding,
    auth.request.signal,
  );
  const fresh = openAccountHandoff(handoff, configuration.csrfSecret, configuration.appOrigin);
  const action = requireAccountRecoveryBinding(
    binding,
    fresh.binding,
    configuration.csrfSecret,
    configuration.appOrigin,
  );
  auth.requireUsable();
  if (auth.request.signal.aborted) throw new AccountRequestDenied(401);
  // Suppress before the exchange can queue SDK session cookies, including wrong-purpose replies.
  auth.suppressAuthCookiePublication();
  let token: string | undefined;
  try {
    const result = await auth.client.auth.exchangeCodeForSession(fresh.code, {
      flowId: fresh.flowId,
    });
    token = result.error === null ? result.data.session?.access_token : undefined;
    if (
      !token ||
      result.error !== null ||
      !("redirectType" in result.data) ||
      result.data.redirectType !== "recovery"
    )
      throw new AccountRequestDenied(401);
    auth.suppressAuthCookiePublication();
    const identity = await verifyAccountTokenIdentity(auth, token);
    const live = await auth.client.auth.getUser(token);
    const signed = await auth.client.auth.getClaims(token);
    const now = Date.now(),
      amr = signed.data?.claims.amr;
    const entries: readonly unknown[] = Array.isArray(amr) ? amr : [];
    const otp = entries.find(
      (entry): entry is { method: "otp"; timestamp: number } =>
        entry !== null &&
        typeof entry === "object" &&
        "method" in entry &&
        entry.method === "otp" &&
        "timestamp" in entry &&
        typeof entry.timestamp === "number" &&
        Number.isSafeInteger(entry.timestamp) &&
        entry.timestamp * 1000 <= now &&
        entry.timestamp * 1000 > now - 600_000,
    );
    if (
      live.error !== null ||
      signed.error !== null ||
      !otp ||
      !live.data?.user.email ||
      live.data.user.id !== identity.userId ||
      result.data.user?.id !== identity.userId ||
      accountRecoveryRecipientDigest(live.data.user.email, configuration.csrfSecret) !==
        action.recipientDigest ||
      action.expiresAt <= now ||
      identity.assurance !== "aal1"
    )
      throw new AccountRequestDenied(401);
    requireAccountIdentityRequest(auth, identity);
    recoveryIdentities.set(identity, {
      auth,
      expiresAt: Math.min(action.expiresAt, identity.expiresAt, otp.timestamp * 1000 + 600_000),
    });
    return identity;
  } catch (error) {
    // Failed provenance supplies no SQL denial authority. Never revoke before durable denial;
    // an exchange may have produced a session, but its cleanup and outcome remain unconfirmed.
    auth.suppressAuthCookiePublication();
    throw error;
  }
}

/** Fixed credential authority orchestration using only this request's captured bearer.
 * A first-insertion claim with acknowledged SQL COMMIT is required before one guarded SDK call.
 * Password denial survives all later failures. Evidence receipt uses its narrow server-only permit,
 * not a poisoned request's general identity authority; no blind dispatch or cleanup retry occurs.
 * The password action additionally requires the reauthenticated exact-token cookie and one-use nonce.
 * @param passwordActionCookie Server-owned action cookie, required for password commands only.
 * @returns Browser-safe evidence and, only after recorded reauthentication, an HTTP-only cookie
 * publication candidate. Never serialize the entire result to the browser; publish only `reply`.
 */
export async function runVerifiedAccountCredential(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
  configuration: AccountCredentialConfiguration,
  network: string,
  input: AccountCredentialInput,
  passwordActionCookie?: string,
): Promise<{
  reply: AccountCredentialReply;
  passwordAction?: { cookie: string; nonce: string; expiresAt: number };
}> {
  const command = accountCredentialInput.parse(input);
  requireAccountIdentityRequest(auth, identity);
  const requireRecovery = () => {
    const proof = recoveryIdentities.get(identity);
    if (!proof || proof.auth !== auth || proof.expiresAt <= Date.now())
      throw new AccountRequestDenied(401);
  };
  if (command.kind === "recovery_password") requireRecovery();
  if (identity.assurance !== "aal1" || !isIP(network) || network.length > 45)
    throw new AccountRequestDenied(401);
  const token = verifiedTokens.get(identity)!.token;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) || token.length + 7 > 16384)
    throw new AccountRequestDenied(401);
  auth.suppressAuthCookiePublication();
  await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
  requireAccountIdentityRequest(auth, identity);
  const passwordSubject = Object.freeze({
    userId: identity.userId,
    sessionId: identity.authSessionId,
    expiresAt: identity.expiresAt,
    tokenDigest: createHmac("sha256", auth.configuration.csrfSecret)
      .update(`stratum-account-password-token-v1:${auth.configuration.appOrigin}:${token}`)
      .digest("hex"),
  });
  if (command.kind === "password") {
    requireAccountPasswordBinding(
      passwordActionCookie,
      command.continuation,
      passwordSubject,
      auth.configuration.csrfSecret,
      auth.configuration.appOrigin,
    );
    await consumeAccountPasswordAction(
      auth.configuration,
      command.continuation,
      auth.request.signal,
    );
    // Consumption is never refunded. Recheck expiry after the shared-store await, before SQL claim.
    requireAccountIdentityRequest(auth, identity);
    requireAccountPasswordBinding(
      passwordActionCookie,
      command.continuation,
      passwordSubject,
      auth.configuration.csrfSecret,
      auth.configuration.appOrigin,
    );
  }
  // Only fixed secret-free commands go to the independent backend. The receipt carries no bearer.
  const send = async (phase: "claim" | "receipt", body: object) => {
    const payload = JSON.stringify(body);
    if (Buffer.byteLength(payload, "utf8") > 4096) throw new AccountRequestDenied(413);
    const signal = AbortSignal.any([auth.request.signal, AbortSignal.timeout(38000)]);
    const response = await fetch(`${configuration.origin}/v1/credentials/${phase}`, {
      method: "POST",
      body: payload,
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Host: new URL(configuration.origin).host,
        Origin: auth.configuration.appOrigin,
        ...(phase === "claim" ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
        "x-stratum-ingress": configuration.ingressKey,
        "x-stratum-network": network,
      },
    });
    if (
      response.redirected ||
      response.headers.has("set-cookie") ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      throw new Error();
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 4096)) throw new Error();
    const bytes = await accountBodyBytes(response.body, 4096, 3000, 503, signal);
    return {
      status: response.status,
      reply: accountCredentialBackendReply.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      ),
    };
  };
  let claim: AccountCredentialClaim;
  try {
    const result = await send("claim", { kind: command.kind, requestId: command.requestId });
    if (result.reply.state === "denied") {
      const statuses = {
        session: 401,
        conflict: 409,
        budget: 429,
        validation: 400,
        unavailable: 503,
      };
      if (
        result.status !== statuses[result.reply.reason] &&
        !(result.reply.reason === "validation" && result.status === 413)
      )
        throw new Error();
      return { reply: result.reply };
    }
    if (
      result.status !== 200 ||
      result.reply.state !== "claimed" ||
      result.reply.operation !== command.kind ||
      result.reply.requestId !== command.requestId ||
      result.reply.sessionDenial !==
        (command.kind === "reauthenticate" ? "not_required" : "committed")
    )
      throw new Error();
    claim = result.reply;
  } catch {
    return {
      reply: {
        state: "unknown",
        operation: command.kind,
        phase: "claim",
        provider: "not_attempted",
      },
    };
  }

  let dispatch: "not_dispatched" | "attempted_unknown" | "provider_acknowledged" = "not_dispatched";
  let receipt: "recorded" | "unknown" | "not_attempted" = "not_attempted";
  let sharedFence: "acknowledged" | "unknown" | "not_required" =
    command.kind === "reauthenticate" ? "not_required" : "unknown";
  let cleanup: "acknowledged" | "unknown" | "not_attempted" = "not_attempted";
  const fresh = () => {
    requireAccountIdentityRequest(auth, identity);
    if (
      claim.dispatchBefore <= Date.now() ||
      claim.dispatchBefore > identity.expiresAt ||
      claim.dispatchBefore > Date.now() + 45000
    )
      throw new AccountRequestDenied(401);
    if (command.kind === "recovery_password") requireRecovery();
    if (command.kind === "password")
      requireAccountPasswordBinding(
        passwordActionCookie,
        command.continuation,
        passwordSubject,
        auth.configuration.csrfSecret,
        auth.configuration.appOrigin,
      );
  };
  try {
    fresh();
    if (command.kind !== "reauthenticate") {
      await fenceAccountSession(auth.configuration, identity, auth.request.signal);
      sharedFence = "acknowledged";
    }
    fresh();
    try {
      if (command.kind === "reauthenticate") {
        const result = await auth.guardedCredentialDispatch(
          { kind: "reauthenticate" },
          token,
          fresh,
          () => auth.client.auth.reauthenticate(),
        );
        dispatch = result.error === null ? "provider_acknowledged" : "attempted_unknown";
      } else if (command.kind === "recovery_password") {
        const result = await auth.guardedCredentialDispatch(
          { kind: "recovery_password", password: command.password },
          token,
          fresh,
          () => auth.client.auth.updateUser({ password: command.password }),
        );
        dispatch =
          result.error === null && result.data?.user?.id === identity.userId
            ? "provider_acknowledged"
            : "attempted_unknown";
      } else {
        const operation = {
          kind: "password" as const,
          password: command.password,
          nonce: command.nonce,
          ...(command.currentPassword === undefined
            ? {}
            : { currentPassword: command.currentPassword }),
        };
        const result = await auth.guardedCredentialDispatch(operation, token, fresh, () =>
          auth.client.auth.updateUser({
            password: command.password,
            nonce: command.nonce,
            ...(command.currentPassword === undefined
              ? {}
              : { current_password: command.currentPassword }),
          }),
        );
        // Returned user is response consistency evidence only, never identity/replacement-token authority.
        dispatch =
          result.error === null && result.data?.user?.id === identity.userId
            ? "provider_acknowledged"
            : "attempted_unknown";
      }
    } catch (error) {
      dispatch =
        error instanceof AccountCredentialDispatchFailure && error.dispatch === "not_dispatched"
          ? "not_dispatched"
          : "attempted_unknown";
    }
  } catch {
    /* No SDK call has started; committed denial is not rolled back. */
  }
  // No live/Auth/fence bypass: this exact permit authorizes only one evidence transition in SQL.
  if (!auth.request.signal.aborted && identity.expiresAt > Date.now()) {
    receipt = "unknown";
    try {
      const result = await send("receipt", {
        kind: "receipt",
        requestId: command.requestId,
        claimId: claim.claimId,
        operation: command.kind,
        evidence: dispatch,
        receiptPermit: claim.receiptPermit,
      });
      if (
        result.status === 200 &&
        result.reply.state === "recorded" &&
        result.reply.operation === command.kind &&
        result.reply.requestId === command.requestId
      )
        receipt = "recorded";
    } catch {
      /* Unrecorded/unknown password attempts stay durably blocked; no automatic reconciliation. */
    }
  }
  if (
    command.kind !== "reauthenticate" &&
    sharedFence === "acknowledged" &&
    dispatch === "provider_acknowledged"
  ) {
    try {
      requireAccountIdentityRequest(auth, identity);
      cleanup = "unknown";
      if (await revokeVerifiedCustomerProviderSessions(auth, identity)) cleanup = "acknowledged";
    } catch {
      /* Acknowledged dispatch/denial survive cleanup failure, expiry or poisoning. */
    }
  }
  const reply: AccountCredentialReply = {
    state: "credential",
    operation: command.kind,
    sql: "committed",
    sessionDenial: claim.sessionDenial,
    dispatch,
    receipt,
    sharedFence,
    cleanup,
    cookies: "publication_suppressed",
    continuation: null,
  };
  if (
    command.kind === "reauthenticate" &&
    dispatch === "provider_acknowledged" &&
    receipt === "recorded"
  ) {
    try {
      requireAccountIdentityRequest(auth, identity);
      await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
      requireAccountIdentityRequest(auth, identity);
      const passwordAction = newAccountPasswordBinding(
        passwordSubject,
        auth.configuration.csrfSecret,
        auth.configuration.appOrigin,
      );
      return { reply, passwordAction };
    } catch {
      /* Binding unavailability cannot erase acknowledged claim/provider/receipt evidence. */
    }
  }
  return { reply };
}

/** User-token endpoint: no service credential. Not called with a browser-supplied token/UUID. */
export async function revokeVerifiedAccountSession(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
): Promise<boolean> {
  requireAccountIdentityRequest(auth, identity);
  const result = await auth.client.auth.admin.signOut(verifiedTokens.get(identity)!.token, "local");
  return result.error === null;
}

/** Fixed customer operation only. The token never escapes this server-only association module. */
export async function forwardVerifiedCustomerOperation(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
  configuration: CustomerForwardingConfiguration,
  network: string,
  input: CustomerCommand,
): Promise<{ status: number; reply: CustomerWireReply }> {
  const command = customerCommand.parse(input);
  requireAccountIdentityRequest(auth, identity);
  if (!isIP(network) || network.length > 45) throw new AccountRequestDenied(400);
  const token = verifiedTokens.get(identity)!.token;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) || token.length + 7 > 16384)
    throw new AccountRequestDenied(401);
  const body = JSON.stringify(command);
  if (Buffer.byteLength(body, "utf8") > 16384) throw new AccountRequestDenied(413);
  await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
  requireAccountIdentityRequest(auth, identity);
  // Once dispatched, loss of acknowledgment cannot establish mutation failure or rollback.
  try {
    const signal = AbortSignal.any([auth.request.signal, AbortSignal.timeout(38000)]);
    const response = await fetch(`${configuration.origin}/v1/customer`, {
      method: "POST",
      body,
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Host: new URL(configuration.origin).host,
        Origin: auth.configuration.appOrigin,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "x-stratum-ingress": configuration.ingressKey,
        "x-stratum-network": network,
      },
    });
    if (
      response.redirected ||
      response.headers.has("set-cookie") ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      throw new Error();
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 1048576))
      throw new Error();
    const bytes = await accountBodyBytes(response.body, 1048320, 3000, 503, signal);
    const reply = validateCustomerReply(
      response.status,
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      command,
    );
    if (
      reply.state === "account" ||
      reply.state === "history" ||
      reply.state === "thread" ||
      reply.state === "rights_delivery"
    ) {
      await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
      requireAccountIdentityRequest(auth, identity);
    }
    // A confirmed mutation stays committed even if a later identity/fence/cleanup check fails.
    return { status: response.status, reply };
  } catch {
    if (command.kind !== "read")
      return { status: 503, reply: { state: "unknown", operation: command.kind } };
    throw new AccountRequestDenied(503);
  }
}

/** Fixed manual-obligation forwarding using only the same-request verified token; never exports a bearer.
 * @param auth Existing request-local account Auth scope.
 * @param identity Exact verified identity object from this request.
 * @param configuration Reviewed fixed admin ingress.
 * @param network Trusted ingress network address for independent backend accounting.
 * @param input Exact owned read/create/code/untouched-close/renew/receipt-choice or separate reminder read/choice command;
 * no browser price, recipient, sending authority or confirmation. Reminder reads cannot widen retained payment snapshots.
 * @returns Strict bounded native evidence. A lost dispatched mutation is unknown, never retried; either read fails unavailable.
 */
export async function forwardVerifiedPaymentOperation(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
  configuration: PaymentForwardingConfiguration,
  network: string,
  input: PaymentCommand,
): Promise<{ status: number; reply: PaymentReply }> {
  const command = paymentCommand.parse(input);
  if (
    (command.kind === "payment_reminder_read" || command.kind === "payment_reminder_preference") &&
    !configuration.remindersReviewed
  )
    throw new AccountRequestDenied(503);
  requireAccountIdentityRequest(auth, identity);
  if (!isIP(network) || network.length > 45) throw new AccountRequestDenied(400);
  const token = verifiedTokens.get(identity)!.token,
    body = JSON.stringify(command);
  if (
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ||
    token.length + 7 > 16384 ||
    Buffer.byteLength(body) > 2048
  )
    throw new AccountRequestDenied(400);
  await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
  requireAccountIdentityRequest(auth, identity);
  try {
    const signal = AbortSignal.any([auth.request.signal, AbortSignal.timeout(38000)]);
    const response = await fetch(`${configuration.origin}/v1/payment-customer`, {
      method: "POST",
      body,
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Host: new URL(configuration.origin).host,
        Origin: auth.configuration.appOrigin,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "x-stratum-ingress": configuration.ingressKey,
        "x-stratum-network": network,
      },
    });
    if (
      response.redirected ||
      response.headers.has("set-cookie") ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      throw new Error();
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 1048576)) throw new Error();
    const bytes = await accountBodyBytes(response.body, 1048576, 3000, 503, signal);
    const reply = validatePaymentReply(
      response.status,
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      command,
    );
    if (command.kind === "payment_read" || command.kind === "payment_reminder_read") {
      await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
      requireAccountIdentityRequest(auth, identity);
    }
    return { status: response.status, reply };
  } catch {
    if (command.kind !== "payment_read" && command.kind !== "payment_reminder_read")
      return { status: 503, reply: { state: "unknown", operation: command.kind } };
    throw new AccountRequestDenied(503);
  }
}

/** Fixed owned initialize/recover/verify forwarding with the same request's verified bearer and existing fence.
 * @param auth Existing request-local account scope; its captured token never leaves this server boundary.
 * @param identity Exact verified identity from that scope.
 * @param configuration Reviewed narrow checkout ingress, not provider/SQL authority.
 * @param network Trusted ingress network address for independent backend budget.
 * @param candidate Owned reference/version/request selection only.
 * @returns Matching bounded link/retained/unknown/denied outcome. Redirect/checkout is not payment evidence.
 */
export async function forwardVerifiedCheckoutOperation(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
  configuration: PaymentForwardingConfiguration,
  network: string,
  candidate: CheckoutCommand,
): Promise<{ status: number; reply: CheckoutReply }> {
  const command = checkoutCommand.parse(candidate);
  requireAccountIdentityRequest(auth, identity);
  if (!isIP(network) || network.length > 45) throw new AccountRequestDenied(400);
  const token = verifiedTokens.get(identity)!.token,
    body = JSON.stringify(command);
  if (
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ||
    token.length + 7 > 16384 ||
    Buffer.byteLength(body) > 512
  )
    throw new AccountRequestDenied(400);
  await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
  requireAccountIdentityRequest(auth, identity);
  try {
    const signal = AbortSignal.any([auth.request.signal, AbortSignal.timeout(38000)]);
    const response = await fetch(`${configuration.origin}/v1/paystack-checkout`, {
      method: "POST",
      body,
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Host: new URL(configuration.origin).host,
        Origin: auth.configuration.appOrigin,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "x-stratum-ingress": configuration.ingressKey,
        "x-stratum-network": network,
      },
    });
    if (
      response.redirected ||
      response.headers.has("set-cookie") ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        response.headers.get("content-type") ?? "",
      )
    )
      throw new Error();
    const bytes = await accountBodyBytes(response.body, 8192, 3000, 503, signal);
    const reply = validateCheckoutReply(
      response.status,
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      command,
    );
    await requireUnfencedAccountSession(auth.configuration, identity, auth.request.signal);
    requireAccountIdentityRequest(auth, identity);
    return { status: response.status, reply };
  } catch {
    return { status: 503, reply: { state: "unknown", operation: command.kind } };
  }
}

/** Global user-token cleanup, only after the caller has acknowledged SQL denial and shared fencing. */
export async function revokeVerifiedCustomerProviderSessions(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
): Promise<boolean> {
  requireAccountIdentityRequest(auth, identity);
  const result = await auth.client.auth.admin.signOut(
    verifiedTokens.get(identity)!.token,
    "global",
  );
  return result.error === null;
}

/** SQL acknowledgment survives cleanup failure. This is not yet a cookie-issuance receipt. */
export async function revokeVerifiedCustomerAccess(
  auth: AccountAuthRequest,
  identity: VerifiedAccountIdentity,
  configuration: CustomerForwardingConfiguration,
  network: string,
  command: Extract<CustomerCommand, { kind: "revoke_all" }>,
): Promise<{
  status: number;
  reply:
    | CustomerWireReply
    | {
        state: "revocation";
        operation: "revoke_all";
        sql: "committed";
        sharedFence: "acknowledged" | "unknown";
        provider: "acknowledged" | "unknown" | "not_attempted";
      };
}> {
  const result = await forwardVerifiedCustomerOperation(
    auth,
    identity,
    configuration,
    network,
    command,
  );
  if (result.reply.state !== "committed") return result;
  let sharedFence: "acknowledged" | "unknown" = "unknown";
  let provider: "acknowledged" | "unknown" | "not_attempted" = "not_attempted";
  try {
    await fenceAccountSession(auth.configuration, identity, auth.request.signal);
    sharedFence = "acknowledged";
    requireAccountIdentityRequest(auth, identity);
    provider = "unknown";
    if (await revokeVerifiedCustomerProviderSessions(auth, identity)) provider = "acknowledged";
  } catch {
    /* Durable SQL denial is already committed; no blind cleanup retry. */
  }
  try {
    auth.clearAuthCookies();
  } catch {
    return result;
  }
  return {
    status: 200,
    reply: {
      state: "revocation",
      operation: "revoke_all",
      sql: "committed",
      sharedFence,
      provider,
    },
  };
}

/** Cleanup is restricted to a session produced by this request's SDK operation.
 * This is not permission to cancel a pre-existing session inferred from a cookie. */
export async function discardNewAccountSession(
  auth: AccountAuthRequest,
  token: string | undefined,
): Promise<boolean> {
  let acknowledged = false;
  try {
    if (typeof token === "string" && token.length > 0)
      acknowledged = (await auth.client.auth.admin.signOut(token, "local")).error === null;
  } catch {
    acknowledged = false;
  } finally {
    auth.clearAuthCookies();
  }
  // Expiring a cookie does not prove refresh-token revocation; access JWTs may survive until expiry.
  return acknowledged;
}
