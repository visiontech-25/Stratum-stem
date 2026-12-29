import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
/** Dedicated first-factor runtime for active staff or authorized pending intended identities; never existing-factor recovery.
 * @returns Reviewed isolated configuration or null, including the pending-eligibility migration review gate; no privileged provider secret is accepted.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readStaffEnrollmentConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "STAFF_ENROLLMENT_SQL_REVIEWED",
      "STAFF_ENROLLMENT_PROCESS_ISOLATION_REVIEWED",
      "STAFF_ENROLLMENT_AUTH_REVIEWED",
      "STAFF_ENROLLMENT_INITIAL_FACTOR_REVIEWED",
      "INVITATION_PENDING_ENROLLMENT_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "STAFF_ENROLLMENT_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.STAFF_ENROLLMENT_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.STAFF_ENROLLMENT_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
