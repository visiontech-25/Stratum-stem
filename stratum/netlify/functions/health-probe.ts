import { handleHealthProbe } from "../../src/server/backend/handlers/health-probe";
import { privateJson } from "../../src/server/backend/security/http";

/** Admin-owned machine evidence writer; no liveness claim or measurement occurs on page entry or unsupported methods.
 * @param request Fixed POST with a 20-second invocation deadline; separate runtime isolation/review is required.
 * @returns Generic private receipt; HEAD has no body and unsupported methods perform no writer work.
 */
export default async function healthProbe(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/health-probe" || url.search)
    return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleHealthProbe(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]) }),
  );
}
export const config = { path: "/v1/health-probe" };
