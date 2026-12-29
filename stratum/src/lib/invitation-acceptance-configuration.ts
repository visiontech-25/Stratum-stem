import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
/** Parses only the isolated intended-recipient capability; no authoring/envelope/provider key or active staff admission is required.
 * @returns Null until native acceptance/MFA/pending-enrollment/legal and enforceable Free isolation are reviewed.
 * @remarks Blank gates remain disabled; these flags are not evidence that reviews or runtime verification occurred.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readInvitationAcceptanceConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "INVITATION_ACCEPTANCE_SQL_REVIEWED",
      "INVITATION_ACCEPTANCE_PROCESS_ISOLATION_REVIEWED",
      "INVITATION_ACCEPTANCE_MFA_BINDING_REVIEWED",
      "INVITATION_RECIPIENT_ACCEPTANCE_REVIEWED",
      "INVITATION_PENDING_ENROLLMENT_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "INVITATION_ACCEPTANCE_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: env.INVITATION_ACCEPTANCE_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: env.INVITATION_ACCEPTANCE_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
