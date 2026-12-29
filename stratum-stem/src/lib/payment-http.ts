import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { accountConfiguration, accountJson, accountPostContext } from "./account-http";
import { accountNoStore, type AccountAuthRequest } from "./account-auth-request";
import { AccountRequestDenied, requireAccountHost } from "./account-request-security";
import {
  requireCustomerNetworkAttempt,
  requireCustomerSubjectAttempt,
} from "./account-abuse-control";
import {
  forwardVerifiedPaymentOperation,
  verifyAccountIdentity,
  requireAccountIdentityRequest,
} from "./account-live-identity";
import { paymentForwardingConfiguration } from "./payment-forwarding-configuration";
import { paymentCommand, type PaymentCommand, type PaymentReply } from "./payment-contract";

/** Fixed owned payment POST; no render-time read, amount query, checkout redirect or provider secret.
 * Request-bound Auth/CSRF/budgets/fences precede the restricted backend. Known commits survive cookie
 * finishing failures; denied/unknown work suppresses staged cookies and never retries.
 */
export async function paymentPost(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined;
  let acknowledged:
    | Extract<PaymentReply, { state: "committed" | "receipt_preference" | "reminder_preference" }>
    | undefined;
  try {
    const configuration = accountConfiguration(),
      forwarding = paymentForwardingConfiguration(runtimeEnvironment(), configuration);
    if (request.nextUrl.pathname !== "/api/account/payments" || request.nextUrl.search)
      throw new AccountRequestDenied(400);
    const context = await accountPostContext(request, ["command"]);
    auth = context.auth;
    let command: PaymentCommand;
    try {
      command = paymentCommand.parse(JSON.parse(context.form.command ?? ""));
    } catch {
      throw new AccountRequestDenied(400);
    }
    if (
      (command.kind === "payment_reminder_read" ||
        command.kind === "payment_reminder_preference") &&
      !forwarding.remindersReviewed
    )
      throw new AccountRequestDenied(503);
    await requireCustomerNetworkAttempt(configuration, context.network, request.signal);
    const identity = await verifyAccountIdentity(auth);
    await requireCustomerSubjectAttempt(
      configuration,
      `customer_${command.kind}`,
      identity.userId,
      request.signal,
    );
    requireAccountIdentityRequest(auth, identity);
    const result = await forwardVerifiedPaymentOperation(
      auth,
      identity,
      forwarding,
      context.network,
      command,
    );
    if (
      result.reply.state === "committed" ||
      result.reply.state === "receipt_preference" ||
      result.reply.state === "reminder_preference"
    )
      acknowledged = result.reply;
    const response = accountJson(result.reply, result.status);
    if (result.reply.state === "unknown" || result.reply.state === "denied") {
      auth.suppressAuthCookiePublication();
      return response;
    }
    if (command.kind === "payment_read" || command.kind === "payment_reminder_read")
      requireAccountIdentityRequest(auth, identity);
    return auth.finish(response);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (acknowledged) return accountJson(acknowledged);
    const raw = error instanceof AccountRequestDenied ? error.status : 503;
    const status = [400, 401, 409, 413, 429, 503].includes(raw) ? raw : 400;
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
/** Unsupported methods cannot create Auth/CSRF state or read a ledger. */
export async function paymentMethodDenied(request: NextRequest): Promise<NextResponse> {
  try {
    requireAccountHost(request, accountConfiguration().appOrigin);
  } catch {
    const response = accountJson({ state: "denied", reason: "unavailable" }, 503);
    return request.method === "HEAD"
      ? accountNoStore(new NextResponse(null, { status: 503, headers: response.headers }))
      : response;
  }
  const response = accountJson({ state: "denied", reason: "validation" }, 405);
  response.headers.set("Allow", "POST");
  return request.method === "HEAD"
    ? accountNoStore(new NextResponse(null, { status: 405, headers: response.headers }))
    : response;
}
