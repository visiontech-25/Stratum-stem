import { handleVisit } from "../../src/server/backend/handlers/visit";
import { privateJson } from "../../src/server/backend/security/http";

/** Fixed optional visit ingress, bounded to20 seconds. Unsupported methods do no writer/provider work. */
export default async function visits(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/visits" || url.search) return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleVisit(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]) }),
  );
}
export const config = { path: "/v1/visits" };
