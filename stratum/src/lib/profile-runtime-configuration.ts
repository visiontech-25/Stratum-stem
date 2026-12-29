import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
export type ProfileRuntimeConfiguration = StaffRuntimeConfiguration & {
  imageHosts: readonly string[];
  linkHosts: readonly string[];
};

/** Configuration-only fail-closed own-profile/team runtime, separate from staff/media/customer credentials.
 * @returns Null before any side effect when gates/hosts/credential boundary are absent or malformed.
 * @remarks Flags are not evidence; two-site Netlify Free secret isolation and durable budgets remain open.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readProfileRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): ProfileRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "PROFILE_SQL_REVIEWED",
      "CACHE_INVALIDATION_SQL_REVIEWED",
      "PROFILE_PROCESS_ISOLATION_REVIEWED",
      "PROFILE_MFA_BINDING_REVIEWED",
      "PROFILE_PUBLICATION_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "PROFILE_DATABASE_URL") ||
            /SERVICE_ROLE|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT_PUBLISH/i.test(
              key,
            )),
        ),
      ),
    )
  )
    return null;
  const imageHosts = (environment.PROFILE_IMAGE_HOSTS ?? "").split(",").filter(Boolean);
  const linkHosts = (environment.PROFILE_LINK_HOSTS ?? "").split(",").filter(Boolean);
  if (
    [imageHosts, linkHosts].some(
      (hosts) =>
        hosts.length > 20 ||
        new Set(hosts).size !== hosts.length ||
        hosts.some((host) => !/^[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,63}$/.test(host)),
    )
  )
    return null;
  try {
    const config = readStaffRuntimeConfiguration({
      ...environment,
      STAFF_DATABASE_URL: environment.PROFILE_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.PROFILE_DATABASE_CA_PEM,
    });
    return config.state === "enabled"
      ? { ...config, imageHosts: Object.freeze(imageHosts), linkHosts: Object.freeze(linkHosts) }
      : null;
  } catch {
    return null;
  }
}
