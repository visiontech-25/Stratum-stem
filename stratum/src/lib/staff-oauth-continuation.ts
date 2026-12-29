import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";

import { staffCookieName } from "./staff-auth-request";
import { requireStaffOAuthBinding } from "./staff-oauth-binding";
import { openStaffOAuthHandoff } from "./staff-oauth-handoff";
import {
  requireNoStaffAuthSessionCookies,
  staffPkceCookieDigest,
  type StaffOAuthCookie,
} from "./staff-oauth-pkce";
import { RequestDenied } from "./request-security";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Incoming snapshot only: no SDK, provider, claim, cookie write or authority grant. */
export function requireStaffOAuthContinuation(
  cookies: readonly StaffOAuthCookie[],
  configuration: StaffRuntimeConfiguration,
  flowId: string,
): string {
  if (cookies.some(({ name }) => name === staffCookieName(configuration, "session")))
    throw new RequestDenied(409);
  requireNoStaffAuthSessionCookies(cookies, staffCookieName(configuration, "auth"));
  const bindings = cookies.filter(({ name }) => name === staffCookieName(configuration, "oauth"));
  if (bindings.length !== 1) throw new RequestDenied(400);
  const binding = bindings[0].value;
  const verified = requireStaffOAuthBinding(
    binding,
    flowId,
    configuration,
    configuration.csrfSecret,
  );
  if (
    verified.pkceDigest !==
    staffPkceCookieDigest(
      cookies,
      staffCookieName(configuration, "auth"),
      flowId,
      configuration.csrfSecret,
    )
  )
    throw new RequestDenied(400);
  return binding;
}

/** Revalidate the current incoming handoff at each asynchronous boundary. */
export function requireStaffOAuthHandoff(
  cookies: readonly StaffOAuthCookie[],
  configuration: StaffRuntimeConfiguration,
  selector: string,
) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(selector)) throw new RequestDenied(400);
  const handoffs = cookies.filter(
    ({ name }) => name === staffCookieName(configuration, "oauth-handoff"),
  );
  if (handoffs.length !== 1) throw new RequestDenied(400);
  const handoff = openStaffOAuthHandoff(handoffs[0].value, configuration, configuration.csrfSecret);
  if (
    handoff.selector !== selector ||
    requireStaffOAuthContinuation(cookies, configuration, handoff.flowId) !== handoff.binding
  )
    throw new RequestDenied(400);
  return handoff;
}

/** Minimize before crossing the Server Component boundary. Selector is not a credential.
 * Rendering never exchanges, consumes, renews, clears or repairs a flow.
 */
export function staffOAuthContinuationSelector(
  cookies: readonly StaffOAuthCookie[],
  host: string | null,
): string | null {
  try {
    const configuration = readStaffRuntimeConfiguration(runtimeEnvironment());
    if (configuration.state !== "enabled" || host !== new URL(configuration.appOrigin).host)
      return null;
    const handoffs = cookies.filter(
      ({ name }) => name === staffCookieName(configuration, "oauth-handoff"),
    );
    if (handoffs.length !== 1) return null;
    const handoff = openStaffOAuthHandoff(
      handoffs[0].value,
      configuration,
      configuration.csrfSecret,
    );
    if (requireStaffOAuthContinuation(cookies, configuration, handoff.flowId) !== handoff.binding)
      return null;
    return handoff.selector;
  } catch {
    return null;
  }
}
