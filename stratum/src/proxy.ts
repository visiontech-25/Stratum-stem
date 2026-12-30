import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { foundationHeaders } from "./lib/security-headers";
import { idleBoundary } from "./lib/session-idle";
import { localAuthDevelopment } from "./lib/runtime-environment";

/** Response hardening only. This proxy does not authenticate or authorize anyone. */
export function proxy(request: NextRequest) {
  const nonce = randomBytes(24).toString("base64");
  const captchaLogin =
    request.nextUrl.pathname === "/login" &&
    /^[A-Za-z0-9_-]{20,128}$/.test(process.env.STAFF_TURNSTILE_SITE_KEY ?? "");
  const headers = foundationHeaders(nonce, process.env.NODE_ENV === "development", captchaLogin);
  const requestHeaders = new Headers(request.headers);
  if (localAuthDevelopment()) {
    if (
      requestHeaders.get("host") !== "127.0.0.1:3001" ||
      new URL(request.url).origin !== "http://127.0.0.1:3001"
    )
      return new NextResponse(null, { status: 403 });
    // Cookies are host-wide, not port-wide. Keep customer cookies out of staff requests.
    const cookies = requestHeaders
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .filter((v) => /^stratum-(?!account-)/.test(v));
    if (cookies?.length) requestHeaders.set("cookie", cookies.join("; "));
    else requestHeaders.delete("cookie");
  }
  // Never trust a nonce or CSP supplied by the caller.
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", headers["Content-Security-Policy"]);
  const idle = idleBoundary(
    request,
    requestHeaders,
    "stratum-",
    process.env.APP_ORIGIN,
    process.env.STAFF_CSRF_SECRET,
  );
  const response =
    typeof idle === "function"
      ? idle(NextResponse.next({ request: { headers: requestHeaders } }))
      : idle;
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image|favicon.ico).*)"],
};
