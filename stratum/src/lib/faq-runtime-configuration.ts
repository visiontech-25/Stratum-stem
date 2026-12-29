import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Dedicated FAQ authority with reviewed fixed history/read SQL, separate from testimonials, legal and billing.
 * @param environment Server configuration only; no values are returned to browser components.
 * @returns Null with missing gates, other populated database/provider authority or invalid prerequisites.
 * @remarks Configuration rejection is not process isolation; Netlify Free isolation remains unresolved.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readFaqRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "FAQ_SQL_REVIEWED",
      "CACHE_INVALIDATION_SQL_REVIEWED",
      "FAQ_PROCESS_ISOLATION_REVIEWED",
      "FAQ_MFA_BINDING_REVIEWED",
      "FAQ_PUBLICATION_REVIEWED",
      "FAQ_HISTORY_REVERT_SQL_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "FAQ_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.FAQ_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.FAQ_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
