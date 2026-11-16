import { credentialConfiguration } from "../../src/server/backend/security/credential-configuration";
import { handleCredential } from "../../src/server/backend/handlers/credentials";
import {
  credentialBytes,
  credentialDenial,
  CredentialDenied,
  credentialJson,
} from "../../src/server/backend/security/credential-http";

/** Admin-site credential entrypoint for fixed claim and evidence-only receipt paths.
 * @param request Netlify's Web Request; claim bears the captured user token, receipt forbids bearer/cookies.
 * @returns At most 4096 no-store bytes. Missing reviews/conflicting credentials deny before clients.
 * Cancellation or a lost response never grants retry or proves provider/SQL rollback.
 * @example Netlify dispatches POST /v1/credentials/claim or POST /v1/credentials/receipt.
 */
export default async function credentials(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (
    !["/v1/credentials/claim", "/v1/credentials/receipt"].includes(url.pathname) ||
    url.search ||
    url.hash
  )
    return credentialDenial(new CredentialDenied(400));
  if (request.method !== "POST") {
    const response = credentialJson({ state: "denied", reason: "validation" }, 405);
    response.headers.set("Allow", "POST");
    return request.method === "HEAD"
      ? new Response(null, { status: 405, headers: response.headers })
      : response;
  }
  const cancellation = new AbortController();
  const timer = setTimeout(() => cancellation.abort(), 35000);
  let retained: Response | undefined;
  try {
    const configuration = credentialConfiguration(process.env);
    const bounded = new Request(request, {
      signal: AbortSignal.any([request.signal, cancellation.signal]),
    });
    const response = await handleCredential(bounded, configuration);
    retained = response;
    const bytes = await credentialBytes(response.clone().body, 4096, 3000, bounded.signal);
    return new Response(bytes.slice(), { status: response.status, headers: response.headers });
  } catch (error) {
    // A known sanitized outcome survives cancellation, but never bypass the byte ceiling.
    if (error instanceof CredentialDenied && error.status === 413) return credentialDenial(error);
    return retained ?? credentialDenial(error);
  } finally {
    clearTimeout(timer);
  }
}

export const config = { path: ["/v1/credentials/claim", "/v1/credentials/receipt"] };
