import { handleInquiryDelivery } from "../../src/server/backend/handlers/inquiry-delivery";
import { privateJson } from "../../src/server/backend/security/http";

/** Fixed isolated delivery entry; no browser cookies, arbitrary recipient or automatic queue draining. */
export default async function inquiryDelivery(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/inquiry-delivery" || url.search)
    return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleInquiryDelivery(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(25000)]) }),
  );
}
export const config = { path: "/v1/inquiry-delivery" };
