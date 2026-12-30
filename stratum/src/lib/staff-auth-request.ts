import "server-only";

import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { RequestDenied, requireHost } from "./request-security";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";
import { createStaffAuthDispatchGuard } from "./staff-auth-dispatch";
import { publishIdle } from "./session-idle";
import { staffPkceCookieDigest } from "./staff-oauth-pkce";

/** No browser Supabase client: tokens and PKCE verifiers stay in host-only cookies. */
export function staffCookieName(configuration: StaffRuntimeConfiguration, suffix: string): string {
  return `${configuration.secureCookies ? "__Host-" : ""}stratum-${suffix}`;
}

/** Creates a request-local Auth adapter with host-only cookies.
 * @param readOnly Page admission rejects SDK cookie changes and provider mutations, including token refresh.
 * @returns The existing request-bound client; read-only callers close it without finishing a response.
 */
export function createStaffAuthRequest(
  request: NextRequest,
  configuration: StaffRuntimeConfiguration,
  readOnly = false,
) {
  requireHost(request, configuration.appOrigin);
  const authCookie = staffCookieName(configuration, "auth");
  const acceptedName = (name: string) =>
    name === authCookie || name.startsWith(`${authCookie}.`) || name.startsWith(`${authCookie}-`);
  const incoming = request.cookies.getAll().filter(({ name }) => acceptedName(name));
  if (
    incoming.length > 64 ||
    incoming.reduce((size, cookie) => size + Buffer.byteLength(cookie.value, "utf8"), 0) > 32768 ||
    new Set(incoming.map(({ name }) => name)).size !== incoming.length
  )
    throw new RequestDenied(400);
  const jar = new Map(incoming.map(({ name, value }) => [name, value]));
  const pending = new Map<string, { value: string; options: CookieOptions }>();
  const cacheHeaders = new Headers();
  let publishAuthCookies = !readOnly;
  const dispatch = createStaffAuthDispatchGuard(
    request,
    configuration.supabaseUrl,
    () => {
      publishAuthCookies = false;
      pending.clear();
    },
    readOnly,
  );
  const options = {
    path: "/",
    httpOnly: true,
    secure: configuration.secureCookies,
    sameSite: "lax" as const,
  };
  const client = createServerClient(configuration.supabaseUrl, configuration.publishableKey, {
    cookieOptions: { name: authCookie, ...options },
    // Callback parsing requires the selected-flow ID, never a legacy verifier fallback.
    // Hosted redirect allowlisting (including this query parameter) remains a review gate.
    auth: { experimental: { appendPkceFlowIdToRedirects: true } },
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(cookies, headers) {
        if (readOnly) {
          dispatch.close();
          throw new RequestDenied(401);
        }
        if (!publishAuthCookies || !dispatch.canPublishCookies()) return;
        // Validate the whole batch before changing the request-local publication state.
        if (cookies.some(({ name }) => !acceptedName(name))) throw new RequestDenied();
        for (const { name, value, options: supplied } of cookies) {
          // Deliberately discard any Domain supplied by an SDK or an ingress.
          const { domain: ignoredDomain, ...bounded } = supplied;
          void ignoredDomain;
          pending.set(name, { value, options: { ...bounded, ...options } });
          if (bounded.maxAge === 0 || !value) jar.delete(name);
          else jar.set(name, value);
        }
        for (const [name, value] of Object.entries(headers)) cacheHeaders.set(name, value);
      },
    },
    global: { fetch: dispatch.fetch },
  });

  return {
    client,
    configuration,
    request,
    guardedDispatch: dispatch.run,
    requireUsable: dispatch.requireUsable,
    /** Ends request-local dispatch without creating a response or publishing cookies. */
    close: dispatch.close,
    selectedPkceDigest(flowId: string): string {
      dispatch.requireUsable();
      return staffPkceCookieDigest(
        [...jar].map(([name, value]) => ({ name, value })),
        authCookie,
        flowId,
        configuration.csrfSecret,
      );
    },
    suppressAuthCookiePublication() {
      publishAuthCookies = false;
      pending.clear();
    },
    clearAuthCookies() {
      for (const name of new Set([...jar.keys(), ...pending.keys()]))
        pending.set(name, { value: "", options: { ...options, maxAge: 0 } });
      jar.clear();
    },
    finish(response: NextResponse): NextResponse {
      dispatch.close();
      if (request.signal.aborted) publishAuthCookies = false;
      for (const [name, value] of cacheHeaders) response.headers.set(name, value);
      response.headers.set(
        "Cache-Control",
        "private, no-cache, no-store, must-revalidate, max-age=0",
      );
      response.headers.set("CDN-Cache-Control", "no-store");
      response.headers.set("Netlify-CDN-Cache-Control", "no-store");
      response.headers.set("Expires", "0");
      response.headers.set("Pragma", "no-cache");
      response.headers.set("Referrer-Policy", "no-referrer");
      response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
      // On admission, the SDK's long-lived identity must not outlast the workspace
      // it just opened. Preserve shorter lifetimes, deletions and separate PKCE cookies.
      const lifetime = response.cookies.get(staffCookieName(configuration, "session"))?.maxAge;
      if (publishAuthCookies) {
        for (const [name, { value, options: cookieOptions }] of pending) {
          const cap =
            lifetime &&
            lifetime > 0 &&
            value &&
            (name === authCookie || name.startsWith(`${authCookie}.`)) &&
            (cookieOptions.maxAge ?? Infinity) > lifetime;
          response.cookies.set(
            name,
            value,
            cap ? { ...cookieOptions, maxAge: lifetime } : cookieOptions,
          );
        }
        if (
          lifetime ||
          [...pending.keys()].some((key) => key === authCookie || key.startsWith(`${authCookie}.`))
        )
          publishIdle(response, authCookie, jar, configuration.csrfSecret);
      }
      return response;
    },
  };
}

export type StaffAuthRequest = ReturnType<typeof createStaffAuthRequest>;
