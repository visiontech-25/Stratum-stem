import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { isIP } from "node:net";

/** Isolated machine-only probe writer configuration; no staff/Auth/provider or read capability. */
export type HealthProbeConfiguration = Readonly<{
  appOrigin: string;
  databaseUrl: string;
  databaseCa: string;
  databaseHostname: string;
  hmacKey: string;
}>;
/** Reads invocation configuration without loading environment files or contacting any service.
 * @param env Server-only values; independent SQL, isolation, target, signature and bounded-retention reviews default off.
 * @returns Narrow configuration, or null for absent reviews, competing secrets or malformed endpoints/credentials.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readHealthProbeConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): HealthProbeConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "HEALTH_INGEST_SQL_REVIEWED",
      "HEALTH_INGEST_ISOLATION_REVIEWED",
      "HEALTH_INGEST_SIGNATURE_REVIEWED",
      "HEALTH_INGEST_TARGETS_REVIEWED",
      "HEALTH_INGEST_RETENTION_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "HEALTH_INGEST_DATABASE_URL") ||
            /SERVICE_ROLE|SUPABASE_SECRET|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT|INVITATION_ENVELOPE|WEBHOOK_SIGNING/i.test(
              key,
            ) ||
            (/(?:^|_)(?:TOKEN|KEY|SECRET)(?:_|$)/.test(key) && key !== "HEALTH_INGEST_HMAC_KEY") ||
            /^(?:STAFF_|CUSTOMER_|CREDENTIAL_|PAYMENT_CUSTOMER_|INQUIRY_|INVITATION_|BILLING_|AUDIT_|CACHE_)/.test(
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
    const databaseUrl = env.HEALTH_INGEST_DATABASE_URL ?? "",
      database = new URL(databaseUrl);
    const databaseCa = env.HEALTH_INGEST_DATABASE_CA_PEM ?? "",
      hmacKey = env.HEALTH_INGEST_HMAC_KEY ?? "";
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
      !/^[A-Za-z0-9_-]{43}$/.test(hmacKey) ||
      Buffer.from(hmacKey, "base64url").length !== 32 ||
      Buffer.from(hmacKey, "base64url").toString("base64url") !== hmacKey
    )
      return null;
    return { appOrigin, databaseUrl, databaseCa, databaseHostname: database.hostname, hmacKey };
  } catch {
    return null;
  }
}
