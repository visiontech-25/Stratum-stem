import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import { readFoundationConfiguration, ConfigurationError } from "./configuration";

type Environment = Readonly<Record<string, string | undefined>>;
const REVIEW_GATES = [
  "STAFF_AUTH_SCHEMA_REVIEWED",
  "STAFF_AUTH_ISSUANCE_REVIEWED",
  "STAFF_SIGNED_MFA_PROVENANCE_REVIEWED",
  "STAFF_AUTH_DISPATCH_REVIEWED",
  "STAFF_OAUTH_COMPLETION_REVIEWED",
  "STAFF_TLS_ISOLATION_REVIEWED",
  "STAFF_ABUSE_CONTROLS_REVIEWED",
  "STAFF_AUTH_REVOCATION_REVIEWED",
] as const;

/** Parse staff Auth, restricted SQL/TLS, CSRF and durable abuse configuration before constructing clients.
 * @param environment Server values; isolated reviews are the default, with an explicit reviewed shared admin alternative.
 * @returns Disabled until foundation/reviews are ready, or a private configuration for the staff capability only.
 * @throws ConfigurationError with setting names only for malformed required values after reviews pass.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readStaffRuntimeConfiguration(environment: Environment) {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  const foundation = readFoundationConfiguration(environment);
  if (
    foundation.state !== "configured" ||
    REVIEW_GATES.some((field) => !adminReviewComplete(environment, field)) ||
    Object.entries(environment).some(([name, value]) =>
      adminRuntimeCredentialConflict(environment, name, value, false),
    )
  )
    return { state: "disabled" } as const;
  const secret = environment.STAFF_CSRF_SECRET ?? "";
  const ca = environment.STAFF_DATABASE_CA_PEM ?? "";
  const connection = environment.STAFF_DATABASE_URL ?? "";
  const rateLimitUrl = environment.STAFF_RATE_LIMIT_REST_URL ?? "";
  const rateLimitToken = environment.STAFF_RATE_LIMIT_REST_TOKEN ?? "";
  try {
    const rate = new URL(rateLimitUrl);
    if (
      rate.protocol !== "https:" ||
      !rate.hostname.endsWith(".upstash.io") ||
      rate.username ||
      rate.password ||
      rate.pathname !== "/" ||
      rate.search ||
      rate.hash ||
      rate.port
    )
      throw new Error("Invalid rate-limit endpoint");
  } catch {
    throw new ConfigurationError(["STAFF_RATE_LIMIT_REST_URL"]);
  }
  // Enforce length and alphabet independently; never trim credential inputs.
  if (
    rateLimitToken.length < 20 ||
    rateLimitToken.length > 4096 ||
    /[^A-Za-z0-9_=-]/.test(rateLimitToken)
  )
    throw new ConfigurationError(["STAFF_RATE_LIMIT_REST_TOKEN"]);
  if (secret.length < 43 || secret.length > 128 || /[^A-Za-z0-9_-]/.test(secret))
    throw new ConfigurationError(["STAFF_CSRF_SECRET"]);
  if (!/^[A-Za-z0-9_-]{20,128}$/.test(environment.STAFF_TURNSTILE_SITE_KEY ?? ""))
    throw new ConfigurationError(["STAFF_TURNSTILE_SITE_KEY"]);
  if (!ca.includes("-----BEGIN CERTIFICATE-----"))
    throw new ConfigurationError(["STAFF_DATABASE_CA_PEM"]);
  try {
    const url = new URL(connection);
    if (
      url.protocol !== "postgresql:" ||
      !url.hostname ||
      !url.username ||
      !url.password ||
      url.search ||
      url.hash ||
      !/^\/[A-Za-z0-9_-]+$/.test(url.pathname) ||
      ["postgres", "stratum_migrator", "stratum_bootstrap", "service_role"].includes(
        decodeURIComponent(url.username),
      )
    )
      throw new Error("Invalid restricted connection");
    return {
      state: "enabled",
      appOrigin: foundation.appOrigin,
      supabaseUrl: foundation.supabaseUrl,
      publishableKey: foundation.publishableKey,
      csrfSecret: secret,
      databaseUrl: connection,
      databaseCa: ca,
      databaseHostname: url.hostname,
      rateLimitUrl,
      rateLimitToken,
      secureCookies: new URL(foundation.appOrigin).protocol === "https:",
    } as const;
  } catch {
    throw new ConfigurationError(["STAFF_DATABASE_URL"]);
  }
}

export type StaffRuntimeConfiguration = Extract<
  ReturnType<typeof readStaffRuntimeConfiguration>,
  { state: "enabled" }
>;
