import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Dedicated read-only audit configuration; review flags do not prove native/hosting isolation.
 * @param environment Server-only environment; other capability/provider credentials cause rejection.
 * @returns Valid existing staff/TLS configuration or null, without a network request or activation.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readAuditRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    ["AUDIT_SQL_REVIEWED", "AUDIT_PROCESS_ISOLATION_REVIEWED", "AUDIT_REDACTION_REVIEWED"].some(
      (key) => !adminReviewComplete(environment, key),
    )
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
          ((key.endsWith("DATABASE_URL") && key !== "AUDIT_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.AUDIT_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.AUDIT_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
