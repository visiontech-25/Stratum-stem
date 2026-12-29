import { runtimeEnvironment } from "@/lib/runtime-environment";
import {
  INQUIRY_DOCUMENT_HEADER,
  INQUIRY_PATH_HEADER,
  inquiryDocument,
} from "./lib/inquiry-configuration";
import { randomBytes } from "node:crypto";
import { publicMediaConfiguration } from "./lib/public-media-contract";
import { publicTeamConfiguration } from "./lib/public-team-contract";
import { NextRequest, NextResponse } from "next/server";
import { foundationHeaders } from "./lib/security-headers";
import {
  ACCOUNT_INITIATION_DOCUMENT_HEADER,
  ACCOUNT_INITIATION_PATH_HEADER,
  accountInitiationDocument,
} from "./lib/account-initiation-presentation";

/** Response hardening only. This proxy does not authenticate or authorize anyone. */
export function proxy(request: NextRequest) {
  const nonce = randomBytes(24).toString("base64");
  const loginDocument = accountInitiationDocument(request, runtimeEnvironment());
  const mediaPath = ["/", "/studio", "/academy", "/studio/portfolio"].includes(
    new URL(request.url).pathname,
  );
  const media = !loginDocument && mediaPath ? publicMediaConfiguration(runtimeEnvironment()) : null;
  const profilePath = ["/", "/team"].includes(new URL(request.url).pathname);
  const team = !loginDocument && profilePath ? publicTeamConfiguration(runtimeEnvironment()) : null;
  const inquiry = inquiryDocument(request, runtimeEnvironment());
  const headers = foundationHeaders(
    nonce,
    process.env.NODE_ENV === "development",
    loginDocument,
    media?.imageHosts ?? null,
    team?.imageHosts ?? null,
    inquiry,
  );
  const requestHeaders = new Headers(request.headers);
  // Never trust a nonce, CSP or document-presentation marker supplied by the caller.
  requestHeaders.delete(INQUIRY_DOCUMENT_HEADER);
  requestHeaders.delete(INQUIRY_PATH_HEADER);
  requestHeaders.set(INQUIRY_PATH_HEADER, new URL(request.url).pathname);
  if (inquiry) requestHeaders.set(INQUIRY_DOCUMENT_HEADER, nonce);
  requestHeaders.delete(ACCOUNT_INITIATION_DOCUMENT_HEADER);
  requestHeaders.delete(ACCOUNT_INITIATION_PATH_HEADER);
  requestHeaders.set(ACCOUNT_INITIATION_PATH_HEADER, new URL(request.url).pathname);
  if (loginDocument) requestHeaders.set(ACCOUNT_INITIATION_DOCUMENT_HEADER, nonce);
  headers["Content-Security-Policy"] = headers["Content-Security-Policy"].replace(
    "frame-ancestors 'none'",
    "frame-ancestors 'self' https://aistudio.google.com https://*.google.com",
  );
  delete headers["X-Frame-Options"];
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", headers["Content-Security-Policy"]);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static/|_next/image|favicon.ico).*)"],
};
