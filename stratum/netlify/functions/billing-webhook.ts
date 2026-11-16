import { handleBillingWebhook } from "../../src/server/backend/handlers/billing-webhook";
import { privateJson } from "../../src/server/backend/security/http";

/** Fixed admin-owned Brevo billing evidence endpoint, never a sender or financial operation.
 * @param request Provider callback on the exact POST path with a local20-second dispatch deadline.
 * @returns Generic no-store evidence acknowledgement; unsupported paths/methods perform no work.
 */
export default async function billingWebhook(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/billing-webhook" || url.search)
    return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleBillingWebhook(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]) }),
  );
}
export const config = { path: "/v1/billing-webhook" };
