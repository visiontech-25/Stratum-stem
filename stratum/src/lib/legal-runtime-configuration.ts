import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Separate customer legal publication configuration, never policy/consent acceptance or staff bootstrap.
 * @returns Null unless dedicated SQL/MFA/publication/isolation/retirement review prerequisites are supplied.
 * @remarks Free credential isolation and existing durable Auth budgets remain unresolved external gates.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readLegalRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "LEGAL_SQL_REVIEWED",
      "LEGAL_AUDIENCE_SQL_REVIEWED",
      "LEGAL_PROCESS_ISOLATION_REVIEWED",
      "LEGAL_MFA_BINDING_REVIEWED",
      "LEGAL_PUBLICATION_REVIEWED",
      "LEGAL_RETIREMENT_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "LEGAL_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.LEGAL_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.LEGAL_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
