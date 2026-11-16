import { handleInquiryWebhook } from "../../src/server/backend/handlers/inquiry-webhook";
import { privateJson } from "../../src/server/backend/security/http";

/** Fixed admin-owned Brevo header-authenticated provider-event endpoint; no browser/queue or provider-send authority.
 * @returns Generic no-store evidence acknowledgement; unsupported paths/methods perform no work.
 */
export default async function inquiryWebhook(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/inquiry-webhook" || url.search)
    return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleInquiryWebhook(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]) }),
  );
}
export const config = { path: "/v1/inquiry-webhook" };
