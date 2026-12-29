import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
/** Parses the isolated cofounder customer eligibility capability; reviews are required and all blank gates deny requests.
 * @returns Reviewed configuration or null; provider/other database authority cannot be combined here.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readCustomerEligibilityConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "CUSTOMER_ELIGIBILITY_SQL_REVIEWED",
      "CUSTOMER_ELIGIBILITY_PROCESS_ISOLATION_REVIEWED",
      "CUSTOMER_ELIGIBILITY_MFA_BINDING_REVIEWED",
      "CUSTOMER_ELIGIBILITY_ADULT_REVIEW_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "CUSTOMER_ELIGIBILITY_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: env.CUSTOMER_ELIGIBILITY_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: env.CUSTOMER_ELIGIBILITY_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
