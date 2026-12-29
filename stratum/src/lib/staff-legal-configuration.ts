import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Staff-only publication credentials; never own-policy acceptance or public/customer legal authority.
 * @returns Null unless dedicated SQL, MFA, publication, retirement and isolated-runtime reviews are supplied.
 * @remarks All gates default off; source configuration does not establish enforceable Netlify Free isolation.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readStaffLegalConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "STAFF_LEGAL_SQL_REVIEWED",
      "STAFF_LEGAL_PROCESS_ISOLATION_REVIEWED",
      "STAFF_LEGAL_MFA_BINDING_REVIEWED",
      "STAFF_LEGAL_PUBLICATION_REVIEWED",
      "STAFF_LEGAL_RETIREMENT_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "STAFF_LEGAL_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.STAFF_LEGAL_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.STAFF_LEGAL_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
