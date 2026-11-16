import { handleInvitationWebhook } from "../../src/server/backend/handlers/invitation-webhook";
import { privateJson } from "../../src/server/backend/security/http";
/** Fixed Brevo header-authenticated invitation evidence endpoint; cannot send, accept membership or read a token.
 * @param request Provider callback on the exact POST path, bounded by a local dispatch deadline.
 * @returns Generic no-store evidence acknowledgement; unsupported paths and methods perform no work.
 */
export default async function invitationWebhook(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/invitation-webhook" || url.search)
    return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleInvitationWebhook(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]) }),
  );
}
export const config = { path: "/v1/invitation-webhook" };
