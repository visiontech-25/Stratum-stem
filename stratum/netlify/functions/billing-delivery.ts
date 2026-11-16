import { handleBillingDelivery } from "../../src/server/backend/handlers/billing-delivery";
import { privateJson } from "../../src/server/backend/security/http";
/** Fixed isolated one-shot billing receipt handler, no browser mail relay or schedule. */
export default async function billingDelivery(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/billing-delivery" || url.search || request.method !== "POST") {
    const response = privateJson({ state: "denied" }, request.method !== "POST" ? 405 : 400);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: response.status, headers: response.headers })
      : response;
  }
  return handleBillingDelivery(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]) }),
  );
}
export const config = { path: "/v1/billing-delivery" };
