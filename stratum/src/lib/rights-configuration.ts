import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
/** Parses isolated rights triage/correction/pages/release/retention/support-redaction SQL configuration; missing reviews or competing credentials deny availability.
 * @param env Server environment; actual SQL/isolation/MFA/triage review is required, including0056 contact/payment SQL. Capture/release additionally requires the separate contact/payment privacy/procedure review.
 * @returns Configuration or null. Review switches do not prove isolation, verify stored contacts or fulfill customer rights.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readRightsConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "RIGHTS_SQL_REVIEWED",
      "RIGHTS_PROCESS_ISOLATION_REVIEWED",
      "RIGHTS_MFA_BINDING_REVIEWED",
      "RIGHTS_TRIAGE_REVIEWED",
      "RIGHTS_CORRECTION_SQL_REVIEWED",
      "RIGHTS_RETENTION_SQL_REVIEWED",
      "RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED",
      "RIGHTS_ACCOUNT_RELEASE_SQL_REVIEWED",
      "RIGHTS_CONTACT_PAYMENT_SQL_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "RIGHTS_DATABASE_URL") ||
            /SERVICE_ROLE|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT_PUBLISH|INVITATION_ENVELOPE_KEY|INVITATION_DELIVERY_KEY|WEBHOOK_SIGNING/i.test(
              key,
            )),
        ),
      ),
    )
  )
    return null;
  try {
    const config = readStaffRuntimeConfiguration({
      ...env,
      STAFF_DATABASE_URL: env.RIGHTS_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: env.RIGHTS_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
