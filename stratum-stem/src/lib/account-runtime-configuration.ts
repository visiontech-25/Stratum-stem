import { readFoundationConfiguration, ConfigurationError } from "./configuration";

type Environment = Readonly<Record<string, string | undefined>>;
export const ACCOUNT_REVIEW_GATES = [
  "ACCOUNT_AUTH_CONFIGURATION_REVIEWED",
  "ACCOUNT_SIGNED_IDENTITY_REVIEWED",
  "ACCOUNT_PKCE_REDIRECTS_REVIEWED",
  "ACCOUNT_TURNSTILE_REVIEWED",
  "ACCOUNT_ABUSE_CONTROLS_REVIEWED",
  "ACCOUNT_NETWORK_INGRESS_REVIEWED",
  "ACCOUNT_AUTH_REVOCATION_REVIEWED",
  "ACCOUNT_SESSION_FENCES_REVIEWED",
] as const;

/** Pure parser for regression source. Only server-only callers may read process.env or retain its output. */
export function readAccountRuntimeConfiguration(environment: Environment) {
  const foundation = readFoundationConfiguration(environment);
  if (
    foundation.state !== "configured" ||
    ACCOUNT_REVIEW_GATES.some((field) => environment[field] !== "true")
  )
    return { state: "disabled" } as const;
  const csrfSecret = environment.ACCOUNT_CSRF_SECRET ?? "";
  const rateLimitUrl = environment.ACCOUNT_RATE_LIMIT_REST_URL ?? "";
  const rateLimitToken = environment.ACCOUNT_RATE_LIMIT_REST_TOKEN ?? "";
  const abuseNamespace = environment.ACCOUNT_ABUSE_NAMESPACE ?? "";
  const networkHeader = environment.ACCOUNT_TRUSTED_NETWORK_HEADER ?? "";
  const turnstileSecret = environment.ACCOUNT_TURNSTILE_SECRET ?? "";
  const turnstileSiteKey = environment.NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY ?? "";
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(csrfSecret))
    throw new ConfigurationError(["ACCOUNT_CSRF_SECRET"]);
  try {
    const url = new URL(rateLimitUrl);
    if (
      url.protocol !== "https:" ||
      !url.hostname.endsWith(".upstash.io") ||
      url.port ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error("Invalid endpoint");
  } catch {
    throw new ConfigurationError(["ACCOUNT_RATE_LIMIT_REST_URL"]);
  }
  if (!/^[A-Za-z0-9_=-]{20,4096}$/.test(rateLimitToken))
    throw new ConfigurationError(["ACCOUNT_RATE_LIMIT_REST_TOKEN"]);
  if (!/^[a-z0-9-]{8,40}$/.test(abuseNamespace))
    throw new ConfigurationError(["ACCOUNT_ABUSE_NAMESPACE"]);
  if (networkHeader !== "cf-connecting-ip" && networkHeader !== "x-real-ip")
    throw new ConfigurationError(["ACCOUNT_TRUSTED_NETWORK_HEADER"]);
  if (!/^[A-Za-z0-9_-]{20,2048}$/.test(turnstileSecret))
    throw new ConfigurationError(["ACCOUNT_TURNSTILE_SECRET"]);
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(turnstileSiteKey))
    throw new ConfigurationError(["NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY"]);
  return {
    state: "enabled",
    appOrigin: foundation.appOrigin,
    supabaseUrl: foundation.supabaseUrl,
    publishableKey: foundation.publishableKey,
    csrfSecret,
    rateLimitUrl,
    rateLimitToken,
    abuseNamespace,
    networkHeader,
    turnstileSecret,
    turnstileSiteKey,
    secureCookies: new URL(foundation.appOrigin).protocol === "https:",
  } as const;
}

export type AccountRuntimeConfiguration = Extract<
  ReturnType<typeof readAccountRuntimeConfiguration>,
  { state: "enabled" }
>;
