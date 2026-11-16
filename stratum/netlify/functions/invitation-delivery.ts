import { handleInvitationDelivery } from "../../src/server/backend/handlers/invitation-delivery";
import { privateJson } from "../../src/server/backend/security/http";
/** Fixed isolated invitation sender, not a browser mail relay or automatic outbox drain. */
export default async function invitationDelivery(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/invitation-delivery" || url.search)
    return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleInvitationDelivery(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(25000)]) }),
  );
}
export const config = { path: "/v1/invitation-delivery" };
