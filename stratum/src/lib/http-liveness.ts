/** Anonymous HTTP liveness only; no Auth, database, provider, telemetry or secret access.
 * This independent app-local handler proves that this request reached the route.
 * It does not establish readiness of any other application capability.
 */
const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "private, no-store, max-age=0",
  "CDN-Cache-Control": "no-store",
  "Netlify-CDN-Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

/** Answers a fixed liveness request without starting any downstream operation.
 * @param request GET/HEAD at `/api/health`, without query parameters; other inputs are denied.
 * @returns A generic HTTP-only receipt (200), malformed-path denial (400), or method denial (405).
 * HEAD always has an empty body; no cookie, diagnostic, identity or CORS authority is returned.
 */
export function httpLiveness(request: Request): Response {
  const url = new URL(request.url);
  const supported = request.method === "GET" || request.method === "HEAD";
  const status = !supported ? 405 : url.pathname !== "/api/health" || url.search ? 400 : 200;
  const body =
    status === 200 ? { state: "responding", check: "http_liveness" } : { state: "denied" };
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    status,
    headers: status === 405 ? { ...headers, Allow: "GET, HEAD" } : headers,
  });
}
