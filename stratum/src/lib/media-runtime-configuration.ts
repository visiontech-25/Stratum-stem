import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Isolated media database/TLS configuration and exact separately reviewed image hosts; no provider authority. */
export type MediaRuntimeConfiguration = StaffRuntimeConfiguration & {
  imageHosts: readonly string[];
};

/** Reads a media-only database configuration; review flags and credential separation deny by default.
 * @returns Configuration or null. No connections/provider calls, and no review is inferred from flags.
 * @remarks Site/function isolation and Free durable budgets remain external activation prerequisites.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readMediaRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): MediaRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "MEDIA_SQL_REVIEWED",
      "CACHE_INVALIDATION_SQL_REVIEWED",
      "MEDIA_PROCESS_ISOLATION_REVIEWED",
      "MEDIA_MFA_BINDING_REVIEWED",
      "MEDIA_PUBLICATION_REVIEWED",
      "MEDIA_HISTORY_REVERT_SQL_REVIEWED",
      "MEDIA_PUBLIC_IDENTITIES_SQL_REVIEWED",
    ].some((key) => !adminReviewComplete(environment, key))
  )
    return null;
  if (
    Object.entries(environment).some(([key, value]) =>
      adminRuntimeCredentialConflict(
        environment,
        key,
        value,
        Boolean(
          value &&
          ((key.endsWith("DATABASE_URL") && key !== "MEDIA_DATABASE_URL") ||
            /SERVICE_ROLE|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT_PUBLISH/i.test(
              key,
            )),
        ),
      ),
    )
  )
    return null;
  const hosts = (environment.MEDIA_IMAGE_HOSTS ?? "").split(",").filter(Boolean);
  if (
    hosts.length > 20 ||
    new Set(hosts).size !== hosts.length ||
    hosts.some((host) => !/^[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,63}$/.test(host))
  )
    return null;
  try {
    // Reuse existing Auth/CSRF/TLS/budget contract without granting the staff database credential.
    const config = readStaffRuntimeConfiguration({
      ...environment,
      STAFF_DATABASE_URL: environment.MEDIA_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.MEDIA_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? { ...config, imageHosts: Object.freeze(hosts) } : null;
  } catch {
    return null;
  }
}
