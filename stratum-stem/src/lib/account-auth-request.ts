import "server-only";

import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { AccountRequestDenied, requireAccountHost } from "./account-request-security";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { publishIdle } from "./session-idle";
import { createAccountCredentialDispatchGuard } from "./account-credential-dispatch";

export function accountCookieName(
  configuration: AccountRuntimeConfiguration,
  suffix: string,
): string {
  return `${configuration.secureCookies ? "__Host-" : ""}stratum-account-${suffix}`;
}

/** Reads at most one named host-only action cookie, rejecting raw duplicate names before selection.
 * @param suffix Fixed server-selected cookie suffix, never caller input.
 * @returns The cookie value, or undefined when absent. This grants no action or identity authority.
 * @throws AccountRequestDenied when multiple raw Cookie entries use the same name.
 */
export function accountUniqueCookie(
  request: NextRequest,
  configuration: AccountRuntimeConfiguration,
  suffix: string,
): string | undefined {
  const name = accountCookieName(configuration, suffix);
  const entries = (request.headers.get("cookie") ?? "").split(";");
  if (
    entries.filter(
      (entry) => entry.indexOf("=") >= 0 && entry.slice(0, entry.indexOf("=")).trim() === name,
    ).length > 1
  )
    throw new AccountRequestDenied(400);
  return request.cookies.get(name)?.value;
}

export function accountNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-cache, no-store, must-revalidate, max-age=0");
  response.headers.set("CDN-Cache-Control", "no-store");
  response.headers.set("Netlify-CDN-Cache-Control", "no-store");
  response.headers.set("Expires", "0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return response;
}

/** One host-only, server-managed SSR client per request; no sibling runtime or browser client. */
export function createAccountAuthRequest(
  request: NextRequest,
  configuration: AccountRuntimeConfiguration,
) {
  requireAccountHost(request, configuration.appOrigin);
  const name = accountCookieName(configuration, "auth");
  const accepts = (candidate: string) =>
    candidate === name || candidate.startsWith(`${name}.`) || candidate.startsWith(`${name}-`);
  const incoming = request.cookies.getAll().filter((cookie) => accepts(cookie.name));
  if (
    incoming.length > 64 ||
    incoming.reduce((size, cookie) => size + Buffer.byteLength(cookie.value, "utf8"), 0) > 32768 ||
    new Set(incoming.map((cookie) => cookie.name)).size !== incoming.length
  )
    throw new AccountRequestDenied(400);
  const jar = new Map(incoming.map((cookie) => [cookie.name, cookie.value]));
  const pending = new Map<string, { value: string; options: CookieOptions }>();
  const cacheHeaders = new Headers();
  const cookieOptions = {
    path: "/",
    httpOnly: true,
    secure: configuration.secureCookies,
    sameSite: "lax" as const,
  };
  let publishAuthCookies = true;
  const dispatch = createAccountCredentialDispatchGuard(request, configuration.supabaseUrl, () => {
    publishAuthCookies = false;
    pending.clear();
  });
  const client = createServerClient(configuration.supabaseUrl, configuration.publishableKey, {
    cookieOptions: { name, ...cookieOptions },
    auth: { experimental: { appendPkceFlowIdToRedirects: true } },
    cookies: {
      getAll: () => [...jar].map(([cookieName, value]) => ({ name: cookieName, value })),
      setAll(cookies, headers) {
        if (!publishAuthCookies || !dispatch.canPublishCookies()) return;
        // Namespace denial must not leave partial request-local writes or headers.
        if (cookies.some((cookie) => !accepts(cookie.name))) throw new AccountRequestDenied();
        for (const cookie of cookies) {
          const { domain: ignoredDomain, ...supplied } = cookie.options;
          void ignoredDomain;
          pending.set(cookie.name, {
            value: cookie.value,
            options: { ...supplied, ...cookieOptions },
          });
          if (supplied.maxAge === 0 || !cookie.value) jar.delete(cookie.name);
          else jar.set(cookie.name, cookie.value);
        }
        for (const [header, value] of Object.entries(headers)) cacheHeaders.set(header, value);
      },
    },
    global: { fetch: dispatch.fetch },
  });
  return {
    client,
    configuration,
    request,
    guardedCredentialDispatch: dispatch.run,
    requireUsable: dispatch.requireUsable,
    close: dispatch.close,
    suppressAuthCookiePublication() {
      publishAuthCookies = false;
      pending.clear();
    },
    // Session-cookie presence prevents silent switching, but grants no identity trust.
    // PKCE suffix cookies alone are expected on confirmation and do not imply a signed-in user.
    hasSessionCookies: incoming.some(
      (cookie) => cookie.name === name || cookie.name.startsWith(`${name}.`),
    ),
    clearAuthCookies() {
      for (const cookieName of new Set([...jar.keys(), ...pending.keys()]))
        pending.set(cookieName, { value: "", options: { ...cookieOptions, maxAge: 0 } });
      jar.clear();
    },
    finish(response: NextResponse): NextResponse {
      dispatch.close();
      if (request.signal.aborted) publishAuthCookies = false;
      for (const [header, value] of cacheHeaders) response.headers.set(header, value);
      if (publishAuthCookies) {
        for (const [cookieName, cookie] of pending)
          response.cookies.set(cookieName, cookie.value, cookie.options);
        if ([...pending.keys()].some((key) => key === name || key.startsWith(`${name}.`)))
          publishIdle(response, name, jar, configuration.csrfSecret);
      }
      return accountNoStore(response);
    },
  };
}

export type AccountAuthRequest = ReturnType<typeof createAccountAuthRequest>;
