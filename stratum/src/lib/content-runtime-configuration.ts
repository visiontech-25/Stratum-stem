import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Dedicated finite content capability configuration; missing genuine isolation/SQL/MFA review fails closed.
 * @param environment Server-only configuration, never browser approvals.
 * @returns Reviewed configuration or null; parsing does not verify hosting isolation or call any provider.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readContentRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "CONTENT_SQL_REVIEWED",
      "CACHE_INVALIDATION_SQL_REVIEWED",
      "CONTENT_PROCESS_ISOLATION_REVIEWED",
      "CONTENT_MFA_BINDING_REVIEWED",
      "CONTENT_PUBLICATION_REVIEWED",
      "CONTENT_PORTFOLIO_MEDIA_SQL_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "CONTENT_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.CONTENT_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.CONTENT_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
