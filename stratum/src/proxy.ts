import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { foundationHeaders } from "./lib/security-headers";

/** Response hardening only. This proxy does not authenticate or authorize anyone. */
export function proxy(request: NextRequest) {
  const nonce = randomBytes(24).toString("base64");
  const captchaLogin =
    request.nextUrl.pathname === "/login" &&
    /^[A-Za-z0-9_-]{20,128}$/.test(process.env.STAFF_TURNSTILE_SITE_KEY ?? "");
  const headers = foundationHeaders(nonce, process.env.NODE_ENV === "development", captchaLogin);
  const requestHeaders = new Headers(request.headers);
  // Never trust a nonce or CSP supplied by the caller.
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", headers["Content-Security-Policy"]);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image|favicon.ico).*)"],
};
