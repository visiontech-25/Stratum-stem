import { localAuthDevelopment, runtimeEnvironment } from "@/lib/runtime-environment";
import {
  INQUIRY_DOCUMENT_HEADER,
  INQUIRY_PATH_HEADER,
  inquiryDocument,
} from "./lib/inquiry-configuration";
import { idleBoundary } from "./lib/session-idle";
import { randomBytes } from "node:crypto";
import { publicMediaConfiguration } from "./lib/public-media-contract";
import { publicTeamConfiguration } from "./lib/public-team-contract";
import { NextRequest, NextResponse } from "next/server";
import { publicDocumentHeaders } from "./lib/security-headers";
import {
  ACCOUNT_INITIATION_DOCUMENT_HEADER,
  ACCOUNT_INITIATION_PATH_HEADER,
  accountInitiationDocument,
} from "./lib/account-initiation-presentation";
import { isPublicIndexablePath, isSiteIndexable } from "./lib/seo";

/** Response hardening only. This proxy does not authenticate or authorize anyone. */
export function proxy(request: NextRequest) {
  const nonce = randomBytes(24).toString("base64");
  const env = runtimeEnvironment();
  const pathname = new URL(request.url).pathname;
  const loginDocument = accountInitiationDocument(request, env);
  const mediaPath = ["/", "/studio", "/academy", "/studio/portfolio"].includes(pathname);
  const media = !loginDocument && mediaPath ? publicMediaConfiguration(env) : null;
  const profilePath = ["/", "/team"].includes(pathname);
  const team = !loginDocument && profilePath ? publicTeamConfiguration(env) : null;
  const inquiry = inquiryDocument(request, env);
  const headers = publicDocumentHeaders(
    nonce,
    process.env.NODE_ENV === "development",
    loginDocument,
    media?.imageHosts ?? null,
    team?.imageHosts ?? null,
    inquiry,
  );
  if (isSiteIndexable(env) && isPublicIndexablePath(pathname)) {
    delete headers["X-Robots-Tag"];
  }
  const requestHeaders = new Headers(request.headers);
  if (localAuthDevelopment()) {
    if (
      requestHeaders.get("host") !== "127.0.0.1:3000" ||
      new URL(request.url).origin !== "http://127.0.0.1:3000"
    )
      return new NextResponse(null, { status: 403 });
    // The listener is loopback-only. All local attempts share one network budget;
    // never let caller-supplied forwarding headers select a different address.
    for (const name of [...requestHeaders.keys()]) {
      if (name.startsWith("x-forwarded-") || name === "forwarded" || name === "cf-connecting-ip")
        requestHeaders.delete(name);
    }
    requestHeaders.set("x-real-ip", "127.0.0.1");
    const cookies = requestHeaders
      .get("cookie")
      ?.split(";")
      .map((v) => v.trim())
      .filter((v) => v.startsWith("stratum-account-"));
    if (cookies?.length) requestHeaders.set("cookie", cookies.join("; "));
    else requestHeaders.delete("cookie");
  }
  // Never trust a nonce, CSP or document-presentation marker supplied by the caller.
  requestHeaders.delete(INQUIRY_DOCUMENT_HEADER);
  requestHeaders.delete(INQUIRY_PATH_HEADER);
  requestHeaders.set(INQUIRY_PATH_HEADER, pathname);
  if (inquiry) requestHeaders.set(INQUIRY_DOCUMENT_HEADER, nonce);
  requestHeaders.delete(ACCOUNT_INITIATION_DOCUMENT_HEADER);
  requestHeaders.delete(ACCOUNT_INITIATION_PATH_HEADER);
  requestHeaders.set(ACCOUNT_INITIATION_PATH_HEADER, pathname);
  if (loginDocument) requestHeaders.set(ACCOUNT_INITIATION_DOCUMENT_HEADER, nonce);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", headers["Content-Security-Policy"]);
  const idle = idleBoundary(
    request,
    requestHeaders,
    "stratum-account-",
    env.NEXT_PUBLIC_APP_ORIGIN,
    env.ACCOUNT_CSRF_SECRET,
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
