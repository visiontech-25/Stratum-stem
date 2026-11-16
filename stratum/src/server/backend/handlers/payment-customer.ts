import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { paymentCommand } from "../contracts/payment.js";
import type { PaymentCustomerConfiguration } from "../security/payment-customer-configuration.js";
import { boundedBytes, customerDenial, CustomerDenied, privateJson } from "../security/http.js";
import { customerBudget } from "../security/customer-budget.js";
import { verifyCustomerIdentity, requireCustomerIdentity } from "../security/customer-identity.js";
import { requireUnfencedCustomer } from "../security/customer-session-fence.js";
import { runPaymentCustomerOperation } from "../database/payment-customer-operations.js";

/** Fixed customer-only owned payment and independently reviewed reminder handler; no provider, staff confirmation or recipient routing.
 * Signed/live identity, shared budgets/fences and native ownership are independently rechecked.
 * Returns bounded no-store evidence; code submission cannot activate a subscription, and notice choice cannot renew or send.
 */
export async function handlePaymentCustomer(
  request: Request,
  configuration: PaymentCustomerConfiguration,
): Promise<Response> {
  try {
    const url = new URL(request.url),
      expected = Buffer.from(configuration.ingressKey),
      received = Buffer.from(request.headers.get("x-stratum-ingress") ?? "");
    const token = request.headers.get("authorization") ?? "",
      network = request.headers.get("x-stratum-network") ?? "";
    if (
      url.origin !== configuration.origin ||
      url.pathname !== "/v1/payment-customer" ||
      url.search ||
      url.hash ||
      request.method !== "POST" ||
      request.headers.get("host") !== new URL(configuration.origin).host ||
      request.headers.get("origin") !== configuration.appOrigin ||
      request.headers.get("content-type") !== "application/json" ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      expected.length !== received.length ||
      !timingSafeEqual(expected, received) ||
      !isIP(network) ||
      network.length > 45 ||
      !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) ||
      token.length > 16384
    )
      throw new CustomerDenied(403);
    const length = request.headers.get("content-length");
    if (length !== null && (!/^\d{1,6}$/.test(length) || Number(length) > 2048))
      throw new CustomerDenied(413);
    await customerBudget(configuration, request, { network });
    let command;
    try {
      command = paymentCommand.parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(await boundedBytes(request, 2048, 3000)),
        ),
      );
    } catch {
      throw new CustomerDenied(400);
    }
    if (
      (command.kind === "payment_reminder_read" ||
        command.kind === "payment_reminder_preference") &&
      !configuration.remindersReviewed
    )
      throw new CustomerDenied(503);
    const identity = await verifyCustomerIdentity(request, token.slice(7), configuration);
    await customerBudget(configuration, request, { subject: identity.userId });
    requireCustomerIdentity(request, identity);
    await requireUnfencedCustomer(configuration, request, identity);
    const reply = await runPaymentCustomerOperation(configuration, request, identity, command);
    if (command.kind === "payment_read" || command.kind === "payment_reminder_read") {
      await requireUnfencedCustomer(configuration, request, identity);
      requireCustomerIdentity(request, identity);
    }
    return privateJson(reply, reply.state === "unknown" ? 503 : 200);
  } catch (error) {
    return customerDenial(error);
  }
}
