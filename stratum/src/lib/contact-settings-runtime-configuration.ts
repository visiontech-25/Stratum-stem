import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Dedicated fixed contact-settings runtime; credentials remain server-only.
 * @param environment Server configuration with genuine reviews; never a browser assertion.
 * @returns Null for missing gates, conflicting populated authority or invalid TLS/Auth prerequisites.
 * @remarks Parsing does not establish Netlify Free process/credential isolation; no provider calls occur here.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readContactRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "SETTINGS_SQL_REVIEWED",
      "CACHE_INVALIDATION_SQL_REVIEWED",
      "SETTINGS_PROCESS_ISOLATION_REVIEWED",
      "SETTINGS_MFA_BINDING_REVIEWED",
      "SETTINGS_CONTACT_PUBLICATION_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "SETTINGS_DATABASE_URL") ||
            /SERVICE_ROLE|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT_PUBLISH/i.test(
              key,
            )),
        ),
      ),
    )
  )
    return null;
  try {
    const config = readStaffRuntimeConfiguration({
      ...environment,
      STAFF_DATABASE_URL: environment.SETTINGS_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.SETTINGS_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
