import { paymentCustomerConfiguration } from "../../src/server/backend/security/payment-customer-configuration";
import { handlePaymentCustomer } from "../../src/server/backend/handlers/payment-customer";
import {
  CustomerDenied,
  customerDenial,
  privateJson,
} from "../../src/server/backend/security/http";

/** Admin-hosted isolated manual obligation ingress; aliases/unsupported methods have no side effects. */
export default async function paymentCustomer(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/payment-customer" || url.search || url.hash)
    return customerDenial(new CustomerDenied(400));
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied", reason: "validation" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  try {
    const configuration = paymentCustomerConfiguration(process.env);
    return await handlePaymentCustomer(
      new Request(request, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(35000)]),
      }),
      configuration,
    );
  } catch (error) {
    return customerDenial(error);
  }
}
/** Fixed custom function path only; the runtime independently rejects the default alias. */
export const config = { path: "/v1/payment-customer" };
