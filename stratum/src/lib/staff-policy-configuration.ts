import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Dedicated own-policy runtime, not the admitted staff, publication or provider credential set.
 * @returns Null unless SQL, MFA, legal and enforceable Free isolation reviews are explicitly supplied.
 * @remarks Blank gates disable requests; configuration is not proof of isolation or legal approval.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readStaffPolicyConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "STAFF_POLICY_SQL_REVIEWED",
      "STAFF_POLICY_PROCESS_ISOLATION_REVIEWED",
      "STAFF_POLICY_MFA_BINDING_REVIEWED",
      "STAFF_POLICY_ACCEPTANCE_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "STAFF_POLICY_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.STAFF_POLICY_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.STAFF_POLICY_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
