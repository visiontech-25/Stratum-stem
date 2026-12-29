import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
/** Parses only the isolated support capability; blank reviews or mixed credentials deny configuration.
 * @param env Server environment. SQL, isolation, own MFA/private handling and the shared redaction/thread SQL require genuine review.
 * @returns Reviewed configuration or null; switches alone do not establish operational isolation.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readSupportConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "SUPPORT_SQL_REVIEWED",
      "SUPPORT_PROCESS_ISOLATION_REVIEWED",
      "SUPPORT_MFA_BINDING_REVIEWED",
      "SUPPORT_HANDLING_REVIEWED",
      "RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "SUPPORT_DATABASE_URL") ||
            /SERVICE_ROLE|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT_PUBLISH|INVITATION_ENVELOPE_KEY|INVITATION_DELIVERY_KEY|WEBHOOK_SIGNING/i.test(
              key,
            )),
        ),
      ),
    )
  )
    return null;
  try {
    const configuration = readStaffRuntimeConfiguration({
      ...env,
      STAFF_DATABASE_URL: env.SUPPORT_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: env.SUPPORT_DATABASE_CA_PEM,
    });
    return configuration.state === "enabled" ? configuration : null;
  } catch {
    return null;
  }
}
