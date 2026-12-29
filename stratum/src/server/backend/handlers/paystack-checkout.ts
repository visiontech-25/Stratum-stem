import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { checkoutCommand, validateCheckoutReply } from "../contracts/checkout";
import { paystackCheckoutConfiguration } from "../security/paystack-configuration";
import { boundedBytes, CustomerDenied, privateJson } from "../security/http";
import { customerBudget } from "../security/customer-budget";
import { verifyCustomerIdentity, requireCustomerIdentity } from "../security/customer-identity";
import { requireUnfencedCustomer } from "../security/customer-session-fence";
import {
  claimPaystackCheckout,
  acceptPaystackCheckout,
  acceptOwnedPaystackSuccess,
} from "../database/paystack-operations";
import { initializePaystack, verifyPaystack } from "../paystack-provider";
/** Fixed owned provider control: initialize once, read a retained link, or independently verify a retained attempt.
 * @param request Same-request signed/live customer ingress; no amount/recipient/callback/recurrence fields.
 * @returns Explicit link or retained/unknown/denied. Verification only retains evidence, never activates a period.
 * @remarks Native intent commits before network work. Only a fresh initialization claim permits provider POST;
 * recovery never initializes and verification uses the fixed read-only provider GET outside SQL transactions.
 * New checkout requires reviewed Google Pay merchant enablement and only the card channel. Paystack's
 * hosted checkout offers Google Pay on that channel; the wallet never authorizes a different amount or period.
 */
export async function handlePaystackCheckout(request: Request): Promise<Response> {
  let attempted = false;
  let operation: "paystack_initialize" | "paystack_recover" | "paystack_verify" =
    "paystack_initialize";
  try {
    const config = paystackCheckoutConfiguration(runtimeEnvironment());
    if (!config) throw new CustomerDenied();
    const url = new URL(request.url),
      supplied = Buffer.from(request.headers.get("x-stratum-ingress") ?? ""),
      expected = Buffer.from(config.ingressKey);
    const token = request.headers.get("authorization") ?? "",
      network = request.headers.get("x-stratum-network") ?? "";
    if (
      request.method !== "POST" ||
      url.origin !== config.origin ||
      url.pathname !== "/v1/paystack-checkout" ||
      url.search ||
      url.hash ||
      request.headers.get("host") !== new URL(config.origin).host ||
      request.headers.get("origin") !== config.appOrigin ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      request.headers.get("content-type") !== "application/json" ||
      expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied) ||
      !isIP(network) ||
      network.length > 45 ||
      !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ||
      token.length > 16384
    )
      throw new CustomerDenied(403);
    await customerBudget(config, request, { network });
    let command;
    try {
      command = checkoutCommand.parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(await boundedBytes(request, 512, 3000)),
        ),
      );
    } catch {
      throw new CustomerDenied(400);
    }
    operation = command.kind;
    // Wallet setup gates initiation, never verification/recovery of an already retained payment.
    // Google Pay runs on Paystack's card channel; app/native contracts do not receive a Google card token.
    if (
      command.kind === "paystack_initialize" &&
      (!config.googlePayReviewed || config.channels.length !== 1 || config.channels[0] !== "card")
    )
      throw new CustomerDenied(503);
    const identity = await verifyCustomerIdentity(request, token.slice(7), config);
    await customerBudget(config, request, { subject: identity.userId });
    await requireUnfencedCustomer(config, request, identity);
    requireCustomerIdentity(request, identity);
    attempted = true;
    const claim = await claimPaystackCheckout(config, request, identity, command);
    if (claim.state === "denied") {
      attempted = false;
      throw new CustomerDenied(409);
    }
    if (claim.state === "unknown") return privateJson({ state: "unknown", operation }, 503);
    requireCustomerIdentity(request, identity);
    if (claim.state === "retained") {
      await requireUnfencedCustomer(config, request, identity);
      requireCustomerIdentity(request, identity);
      return privateJson(validateCheckoutReply(200, claim, command));
    }
    await requireUnfencedCustomer(config, request, identity);
    requireCustomerIdentity(request, identity);
    if (claim.state === "verification_ready") {
      if (command.kind !== "paystack_verify") throw new Error("Verification purpose mismatch.");
      const success = await verifyPaystack(config.apiSecret, claim.expected, request.signal);
      await requireUnfencedCustomer(config, request, identity);
      requireCustomerIdentity(request, identity);
      const recorded = await acceptOwnedPaystackSuccess(
        config,
        request,
        identity,
        command,
        success,
      );
      if (recorded.state !== "retained") return privateJson({ state: "unknown", operation }, 503);
      await requireUnfencedCustomer(config, request, identity);
      requireCustomerIdentity(request, identity);
      return privateJson(validateCheckoutReply(200, recorded, command));
    }
    if (command.kind !== "paystack_initialize") throw new Error("Initialization purpose mismatch.");
    const initialized = await initializePaystack(
      config.apiSecret,
      claim.expected,
      `${config.appOrigin}/pay/${command.reference}`,
      request.signal,
    );
    requireCustomerIdentity(request, identity);
    const accepted = await acceptPaystackCheckout(
      config,
      request,
      identity,
      command,
      initialized.checkoutUrl,
    );
    if (accepted.state !== "checkout") return privateJson({ state: "unknown", operation }, 503);
    // Withhold checkout access after cancellation/fencing; retained native evidence still prevents a second POST.
    await requireUnfencedCustomer(config, request, identity);
    requireCustomerIdentity(request, identity);
    return privateJson(validateCheckoutReply(200, accepted, command));
  } catch (error) {
    if (attempted) return privateJson({ state: "unknown", operation }, 503);
    const raw = error instanceof CustomerDenied ? error.status : 503,
      status = [400, 401, 409, 413, 429, 503].includes(raw) ? raw : 400;
    return privateJson(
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
}
