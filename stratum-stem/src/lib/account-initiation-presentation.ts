import "server-only";

import {
  readAccountRuntimeConfiguration,
  type AccountRuntimeConfiguration,
} from "./account-runtime-configuration";
import { requireAccountHost } from "./account-request-security";
import { publicDocumentHeaders } from "./security-headers";
import type { AccountInitiationAccess } from "./account-initiation-controller";
import { accountRecoveryConfiguration } from "./account-recovery-configuration";

type Environment = Readonly<Record<string, string | undefined>>;
type HeaderReader = Pick<Headers, "get">;
export const ACCOUNT_INITIATION_DOCUMENT_HEADER = "x-account-initiation-document";
export const ACCOUNT_INITIATION_PATH_HEADER = "x-account-initiation-path";
const NONCE = /^[A-Za-z0-9+/]{32}$/;
const disabled: AccountInitiationAccess = Object.freeze({ state: "disabled" });

/** Configuration inspection only. This separate presentation gate never changes handler admission. */
function presentationConfiguration(
  environment: Environment,
  path = "/login",
): AccountRuntimeConfiguration | undefined {
  if (environment.ACCOUNT_INITIATION_PRESENTATION_REVIEWED !== "true") return undefined;
  try {
    const configuration = readAccountRuntimeConfiguration(environment);
    if (configuration.state !== "enabled") return undefined;
    if (path === "/forgot-password") {
      if (environment.ACCOUNT_RECOVERY_PRESENTATION_REVIEWED !== "true") return undefined;
      accountRecoveryConfiguration(environment, configuration);
    } else if (path !== "/login" && path !== "/register") return undefined;
    return configuration;
  } catch {
    return undefined;
  }
}

function documentNavigation(headers: HeaderReader): boolean {
  return (
    headers.get("sec-fetch-dest") === "document" && headers.get("sec-fetch-mode") === "navigate"
  );
}

/** Presentation eligibility, not authentication. No provider, cookie, CSRF or identity operation. */
export function accountInitiationDocument(request: Request, environment: Environment): boolean {
  if (request.method !== "GET" || !documentNavigation(request.headers)) return false;
  try {
    const url = new URL(request.url);
    if (
      !["/login", "/register", "/forgot-password"].includes(url.pathname) ||
      url.search ||
      url.hash
    )
      return false;
    const configuration = presentationConfiguration(environment, url.pathname);
    if (!configuration) return false;
    requireAccountHost(request, configuration.appOrigin);
    return true;
  } catch {
    return false;
  }
}

/** Only named public values leave the server. Requires the Proxy's nonce-bound document policy.
 * @param path Fixed identity path: /login, /register, or separately recovery-reviewed /forgot-password.
 * @returns Disabled for mismatched documents/configuration; never authenticates or authorizes a user.
 */
export function accountInitiationPresentation(
  headers: HeaderReader,
  environment: Environment,
  path = "/login",
): AccountInitiationAccess {
  const nonce = headers.get("x-nonce");
  if (
    !nonce ||
    !NONCE.test(nonce) ||
    !documentNavigation(headers) ||
    headers.get(ACCOUNT_INITIATION_DOCUMENT_HEADER) !== nonce
  )
    return disabled;
  const configuration = presentationConfiguration(environment, path);
  if (
    !configuration ||
    headers.get(ACCOUNT_INITIATION_PATH_HEADER) !== path ||
    headers.get("host") !== new URL(configuration.appOrigin).host
  )
    return disabled;
  const expected = publicDocumentHeaders(nonce, environment.NODE_ENV === "development", true)[
    "Content-Security-Policy"
  ];
  if (headers.get("Content-Security-Policy") !== expected) return disabled;
  return Object.freeze({
    state: "ready",
    origins: Object.freeze({
      appOrigin: configuration.appOrigin,
      supabaseOrigin: configuration.supabaseUrl,
    }),
    policy: Object.freeze({ reviewed: true, nonce }),
  });
}
