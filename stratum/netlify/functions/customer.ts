import { customerConfiguration } from "../../src/server/backend/security/customer-configuration";
import { handleCustomer } from "../../src/server/backend/handlers/customer";
import {
  boundedResponseBytes,
  customerDenial,
  CustomerDenied,
  privateJson,
} from "../../src/server/backend/security/http";

/** Admin-site customer entrypoint; accepts only POST /v1/customer from the authenticated public BFF.
 * @param request Netlify's Web Request; raw HTTP framing/duplicate headers require reviewed host ingress.
 * @returns A bounded no-store customer reply, never Auth cookies or driver diagnostics.
 * Missing configuration fails closed; cancellation does not establish SQL rollback.
 * @example Invoked by Netlify for the configured /v1/customer path, not by browser navigation.
 */
export default async function customer(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/customer" || url.search || url.hash)
    return customerDenial(new CustomerDenied(400));
  if (request.method !== "POST") {
    const response = privateJson({ state: "denied", reason: "validation" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  const cancellation = new AbortController();
  const timer = setTimeout(() => cancellation.abort(), 35000);
  let retained: Response | undefined;
  try {
    const configuration = customerConfiguration(process.env);
    const bounded = new Request(request, {
      signal: AbortSignal.any([request.signal, cancellation.signal]),
    });
    const response = await handleCustomer(bounded, configuration);
    retained = response;
    const bytes = await boundedResponseBytes(response.clone(), 1048576, 3000, bounded.signal);
    return new Response(bytes.slice(), { status: response.status, headers: response.headers });
  } catch (error) {
    // A known sanitized outcome survives cancellation, but never bypass the byte ceiling.
    if (error instanceof CustomerDenied && error.status === 413) return customerDenial(error);
    return retained ?? customerDenial(error);
  } finally {
    clearTimeout(timer);
  }
}

// Custom path replaces the default function alias. Runtime validation also denies aliases.
export const config = { path: "/v1/customer" };
