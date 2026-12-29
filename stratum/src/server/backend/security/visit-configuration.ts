import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { isIP } from "node:net";

/** Isolated optional visit writer configuration; no staff, Auth, provider or aggregate-read authority. */
export type VisitConfiguration = Readonly<{
  appOrigin: string;
  databaseUrl: string;
  databaseCa: string;
  databaseHostname: string;
  hmacKey: string;
  privacyDigest: string;
}>;
/** Parses invocation values only; never loads environment files or changes an approval.
 * @param env SQL/isolation/privacy/signature/retention/abuse reviews default off; competing credentials deny parsing.
 * @returns Narrow configuration or null. Actual policy, TLS, quotas and runtime isolation require independent evidence.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readVisitConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): VisitConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "VISITS_SQL_REVIEWED",
      "VISITS_ISOLATION_REVIEWED",
      "VISITS_PRIVACY_REVIEWED",
      "VISITS_SIGNATURE_REVIEWED",
      "VISITS_RETENTION_REVIEWED",
      "VISITS_ABUSE_REVIEWED",
    ].some((key) => !adminReviewComplete(env, key))
  )
    return null;
  if (
    Object.entries(env).some(([key, value]) =>
      adminRuntimeCredentialConflict(
        env,
        key,
        value,
        Boolean(
          value &&
          ((key.endsWith("DATABASE_URL") && key !== "VISITS_DATABASE_URL") ||
            /SERVICE_ROLE|SUPABASE_SECRET|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT|INVITATION_ENVELOPE/i.test(
              key,
            ) ||
            (/(?:^|_)(?:TOKEN|KEY|SECRET)(?:_|$)/.test(key) && key !== "VISITS_HMAC_KEY") ||
            /^(?:STAFF_|CUSTOMER_|CREDENTIAL_|PAYMENT_CUSTOMER_|INQUIRY_|INVITATION_|BILLING_|AUDIT_|CACHE_|HEALTH_)/.test(
              key,
            )),
        ),
      ),
    )
  )
    return null;
  try {
    const appOrigin = env.APP_ORIGIN ?? "",
      origin = new URL(appOrigin);
    const databaseUrl = env.VISITS_DATABASE_URL ?? "",
      database = new URL(databaseUrl);
    const databaseCa = env.VISITS_DATABASE_CA_PEM ?? "",
      hmacKey = env.VISITS_HMAC_KEY ?? "";
    const privacyDigest = env.VISITS_PRIVACY_DIGEST ?? "";
    if (
      origin.origin !== appOrigin ||
      origin.protocol !== "https:" ||
      origin.username ||
      origin.password ||
      origin.port ||
      !origin.hostname.includes(".") ||
      isIP(origin.hostname) ||
      database.protocol !== "postgresql:" ||
      !database.hostname ||
      !database.username ||
      !database.password ||
      database.search ||
      database.hash ||
      !/^\/[A-Za-z0-9_-]+$/.test(database.pathname) ||
      ["postgres", "service_role", "stratum_migrator", "stratum_bootstrap"].includes(
        decodeURIComponent(database.username),
      ) ||
      !databaseCa.includes("-----BEGIN CERTIFICATE-----") ||
      !/^[a-f0-9]{64}$/.test(privacyDigest) ||
      !/^[A-Za-z0-9_-]{43}$/.test(hmacKey) ||
      Buffer.from(hmacKey, "base64url").length !== 32 ||
      Buffer.from(hmacKey, "base64url").toString("base64url") !== hmacKey
    )
      return null;
    return {
      appOrigin,
      databaseUrl,
      databaseCa,
      databaseHostname: database.hostname,
      hmacKey,
      privacyDigest,
    };
  } catch {
    return null;
  }
}
