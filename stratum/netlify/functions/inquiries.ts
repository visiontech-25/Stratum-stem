import { handleInquiryIntake } from "../../src/server/backend/handlers/inquiry-intake";
import { privateJson } from "../../src/server/backend/security/http";

/** Dedicated admin-owned anonymous inquiry/confirmation function; never a general SQL or mail relay. */
export default async function inquiries(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/inquiries" || url.search) return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleInquiryIntake(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]) }),
  );
}
export const config = { path: "/v1/inquiries" };
