import { handlePaystackWebhook } from "../../src/server/backend/handlers/paystack-webhook";
import { privateJson } from "../../src/server/backend/security/http";
/** Fixed isolated admin provider-event entry; unsupported methods never read or acknowledge events. */
export default async function paystackWebhook(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/paystack-webhook" || url.search || url.hash)
    return privateJson({ state: "unavailable" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "unavailable" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handlePaystackWebhook(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(25000)]) }),
  );
}
/** Same fixed path is independently enforced by the handler; no default alias. */
export const config = { path: "/v1/paystack-webhook" };
