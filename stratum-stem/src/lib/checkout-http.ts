import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { type NextRequest, NextResponse } from "next/server";
import { accountConfiguration, accountJson, accountPostContext } from "./account-http";
import { accountNoStore, type AccountAuthRequest } from "./account-auth-request";
import { requireAccountHost, AccountRequestDenied } from "./account-request-security";
import {
  requireCustomerNetworkAttempt,
  requireCustomerSubjectAttempt,
} from "./account-abuse-control";
import {
  verifyAccountIdentity,
  requireAccountIdentityRequest,
  forwardVerifiedCheckoutOperation,
} from "./account-live-identity";
import { checkoutForwardingConfiguration } from "./checkout-forwarding-configuration";
import { checkoutCommand } from "./checkout-contract";
/** Fixed owned provider BFF; initialize once, read a retained link or independently verify. No provider credentials.
 * @param request Same-host CSRF POST with exact owned selection only.
 * @returns Bounded link/retained/denied/unknown matched to the exact purpose. Cookies are suppressed;
 * verification cannot charge/initialize/activate and a link read cannot mutate financial evidence.
 * New checkout also requires the public Google Pay setup review before identity verification or forwarding.
 * The backend independently checks merchant readiness; withdrawing this review leaves retained recovery available.
 */
export async function checkoutPost(request: NextRequest): Promise<NextResponse> {
  let auth: AccountAuthRequest | undefined,
    dispatched = false;
  let operation: "paystack_initialize" | "paystack_recover" | "paystack_verify" =
    "paystack_initialize";
  try {
    const account = accountConfiguration(),
      forwarding = checkoutForwardingConfiguration(runtimeEnvironment(), account);
    if (request.nextUrl.pathname !== "/api/account/checkout" || request.nextUrl.search)
      throw new AccountRequestDenied(400);
    const context = await accountPostContext(request, ["command"]);
    auth = context.auth;
    let command;
    try {
      command = checkoutCommand.parse(JSON.parse(context.form.command ?? ""));
    } catch {
      throw new AccountRequestDenied(400);
    }
    operation = command.kind;
    if (
      command.kind === "paystack_initialize" &&
      runtimeEnvironment().ACCOUNT_CHECKOUT_GOOGLE_PAY_REVIEWED !== "true"
    )
      throw new AccountRequestDenied(503);
    await requireCustomerNetworkAttempt(account, context.network, request.signal);
    const identity = await verifyAccountIdentity(auth);
    await requireCustomerSubjectAttempt(
      account,
      `customer_${command.kind}`,
      identity.userId,
      request.signal,
    );
    requireAccountIdentityRequest(auth, identity);
    dispatched = true;
    const result = await forwardVerifiedCheckoutOperation(
      auth,
      identity,
      forwarding,
      context.network,
      command,
    );
    auth.suppressAuthCookiePublication();
    return accountJson(result.reply, result.status);
  } catch (error) {
    auth?.suppressAuthCookiePublication();
    if (dispatched) return accountJson({ state: "unknown", operation }, 503);
    const raw = error instanceof AccountRequestDenied ? error.status : 503,
      status = [400, 401, 409, 413, 429, 503].includes(raw) ? raw : 400;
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
/** Unsupported methods are inert, including empty HEAD; no CSRF/Auth/native/provider work. */
export function checkoutMethodDenied(request: NextRequest): NextResponse {
  let response: NextResponse;
  try {
    requireAccountHost(request, accountConfiguration().appOrigin);
    response = accountJson({ state: "denied", reason: "validation" }, 405);
    response.headers.set("Allow", "POST");
  } catch {
    response = accountJson({ state: "denied", reason: "unavailable" }, 503);
  }
  return request.method === "HEAD"
    ? accountNoStore(new NextResponse(null, { status: response.status, headers: response.headers }))
    : response;
}
