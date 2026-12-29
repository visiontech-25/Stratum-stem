import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import {
  accountConfiguration,
  accountJson,
  accountPostContext,
  setAccountCookie,
} from "./account-http";
import { accountNoStore, type AccountAuthRequest } from "./account-auth-request";
import { AccountRequestDenied, requireAccountHost } from "./account-request-security";
import {
  requireCustomerNetworkAttempt,
  requireCustomerSubjectAttempt,
  type AccountAttempt,
} from "./account-abuse-control";
import {
  forwardVerifiedCustomerOperation,
  revokeVerifiedCustomerAccess,
  verifyAccountIdentity,
  requireAccountIdentityRequest,
} from "./account-live-identity";
import { customerForwardingConfiguration } from "./customer-forwarding-configuration";
import {
  customerCommand,
  type CustomerCommand,
  type CustomerPublicReply,
} from "./customer-contract";

const attempts = {
  read: "customer_read",
  onboard: "customer_onboard",
  profile: "customer_profile",
  accept_terms: "customer_accept_terms",
  consent: "customer_consent",
  support: "customer_support",
  rights: "customer_rights",
  revoke_all: "customer_revoke_all",
} as const satisfies Record<CustomerCommand["kind"], AccountAttempt>;

function denial(error: unknown): NextResponse {
  const raw = error instanceof AccountRequestDenied ? error.status : 503;
  const status =
    raw === 401 || raw === 429 || raw === 413 || raw === 409 ? raw : raw === 503 ? 503 : 400;
  const reason =
    status === 401
      ? "session"
      : status === 429
        ? "budget"
        : status === 409
          ? "conflict"
          : status === 503
            ? "unavailable"
            : "validation";
  return accountJson({ state: "denied", reason }, status);
}

/** Route-selected owned command; each request rechecks native identity, ownership and policy.
 * Acknowledged SQL mutation evidence survives response finishing failures. Denied/unknown/catch paths
 * suppress staged Auth cookies, and every path closes request-local provider dispatch without retry.
 */
async function ownedOperation(
  request: NextRequest,
  kind: CustomerCommand["kind"],
): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let acknowledged: Extract<CustomerPublicReply, { state: "committed" }> | undefined;
  try {
    // Gate before constructing Auth or performing any provider/store/data operation.
    const forwarding = customerForwardingConfiguration(
      runtimeEnvironment(),
      accountConfiguration(),
    );
    const context = await accountPostContext(request, ["command"]);
    auth = context.auth;
    let command: CustomerCommand;
    try {
      command = customerCommand.parse(JSON.parse(context.form.command ?? ""));
    } catch {
      throw new AccountRequestDenied(400);
    }
    if (
      command.kind !== kind ||
      (command.kind === "read" &&
        command.history &&
        runtimeEnvironment().ACCOUNT_CUSTOMER_HISTORY_REVIEWED !== "true")
    )
      throw new AccountRequestDenied(400);
    if (
      command.kind === "rights" &&
      command.closeServices &&
      runtimeEnvironment().ACCOUNT_CUSTOMER_SERVICE_CLOSURE_REVIEWED !== "true"
    )
      throw new AccountRequestDenied(503);
    if (
      ((command.kind === "read" && command.thread) || (command.kind === "support" && command.id)) &&
      runtimeEnvironment().ACCOUNT_CUSTOMER_SUPPORT_THREAD_REVIEWED !== "true"
    )
      throw new AccountRequestDenied(503);
    if (
      command.kind === "read" &&
      command.history?.scope === "rights" &&
      runtimeEnvironment().ACCOUNT_CUSTOMER_RIGHTS_HISTORY_REVIEWED !== "true"
    )
      throw new AccountRequestDenied(503);
    if (
      command.kind === "read" &&
      command.rightsDelivery &&
      runtimeEnvironment().ACCOUNT_CUSTOMER_RIGHTS_DELIVERY_REVIEWED !== "true"
    )
      throw new AccountRequestDenied(503);
    await requireCustomerNetworkAttempt(context.configuration, context.network, request.signal);
    const identity = await verifyAccountIdentity(auth);
    await requireCustomerSubjectAttempt(
      context.configuration,
      attempts[kind],
      identity.userId,
      request.signal,
    );
    requireAccountIdentityRequest(auth, identity);
    const result =
      kind === "revoke_all" && command.kind === "revoke_all"
        ? await revokeVerifiedCustomerAccess(auth, identity, forwarding, context.network, command)
        : await forwardVerifiedCustomerOperation(
            auth,
            identity,
            forwarding,
            context.network,
            command,
          );
    if (result.reply.state === "committed") acknowledged = result.reply;
    if (result.reply.state === "revocation")
      acknowledged = { state: "committed", operation: "revoke_all" };
    if (
      result.reply.state === "account" ||
      result.reply.state === "history" ||
      result.reply.state === "thread" ||
      result.reply.state === "rights_delivery"
    )
      requireAccountIdentityRequest(auth, identity);
    // Only the BFF adds publication expiry and the response-bound cookie issuance claim.
    const reply =
      result.reply.state === "account" ||
      result.reply.state === "history" ||
      result.reply.state === "thread" ||
      result.reply.state === "rights_delivery"
        ? { ...result.reply, expiresAt: identity.expiresAt }
        : result.reply.state === "revocation"
          ? { ...result.reply, cookies: "expiry_issued" as const }
          : result.reply;
    if (Buffer.byteLength(JSON.stringify(reply), "utf8") > 1048576)
      throw new AccountRequestDenied(503);
    const response = accountJson(reply, result.status);
    if (result.reply.state === "revocation") {
      for (const suffix of ["binding", "handoff", "csrf"])
        setAccountCookie(response, context.configuration, suffix, "", 0);
    }
    // Do not publish staged refresh cookies on denied/unknown results.
    if (result.reply.state === "denied" || result.reply.state === "unknown") {
      auth.suppressAuthCookiePublication();
      return response;
    }
    return auth.finish(response);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    // A downstream presentation/cookie failure cannot erase an acknowledged SQL mutation.
    if (acknowledged) return accountJson(acknowledged);
    return denial(error);
  } finally {
    auth?.close();
  }
}

export const customerRead = (request: NextRequest) => ownedOperation(request, "read");
export const customerOnboard = (request: NextRequest) => ownedOperation(request, "onboard");
export const customerProfile = (request: NextRequest) => ownedOperation(request, "profile");
export const customerAcceptTerms = (request: NextRequest) =>
  ownedOperation(request, "accept_terms");
export const customerConsent = (request: NextRequest) => ownedOperation(request, "consent");
export const customerSupport = (request: NextRequest) => ownedOperation(request, "support");
export const customerRights = (request: NextRequest) => ownedOperation(request, "rights");
export const customerRevokeAll = (request: NextRequest) => ownedOperation(request, "revoke_all");

/** Rejected methods never construct an Auth client, read a body or stage cookies. */
export async function customerMethodNotAllowed(request: NextRequest): Promise<NextResponse> {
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
