import { handlePaystackCheckout } from "../../src/server/backend/handlers/paystack-checkout";
import { privateJson } from "../../src/server/backend/security/http";
/** Fixed admin-hosted checkout entry. Unsupported methods/aliases are inert; no third backend host. */
export default async function paystackCheckout(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/paystack-checkout" || url.search || url.hash)
    return privateJson({ state: "denied", reason: "validation" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied", reason: "validation" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handlePaystackCheckout(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(35000)]) }),
  );
}
/** No default alias; the handler independently enforces the same fixed path. */
export const config = { path: "/v1/paystack-checkout" };
