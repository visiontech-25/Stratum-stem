import { handleCacheInvalidation } from "../../src/server/backend/handlers/cache-invalidation";
import { privateJson } from "../../src/server/backend/security/http";

/** Fixed cache-only dispatcher; no browser cookies, arbitrary destination or automatic queue loop. */
export default async function cacheInvalidation(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/cache-invalidation" || url.search)
    return privateJson({ state: "denied" }, 400);
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  return handleCacheInvalidation(
    new Request(request, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]) }),
  );
}
export const config = { path: "/v1/cache-invalidation" };
