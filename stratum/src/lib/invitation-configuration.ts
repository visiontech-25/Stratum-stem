import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";
/** Isolated invitation authoring with a server-only sealed delivery envelope, never a browser/provider credential.
 * @returns Reviewed configuration or null; provider delivery/recipient activation is not enabled by these gates.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readInvitationConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): (StaffRuntimeConfiguration & { envelopeKey: string }) | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "INVITATION_SQL_REVIEWED",
      "INVITATION_PROCESS_ISOLATION_REVIEWED",
      "INVITATION_MFA_BINDING_REVIEWED",
      "INVITATION_OWNER_AUTHORITY_REVIEWED",
      "INVITATION_ENVELOPE_REVIEWED",
      "INVITATION_DELIVERY_SQL_REVIEWED",
    ].some((key) => !adminReviewComplete(environment, key))
  )
    return null;
  const envelopeKey = environment.INVITATION_ENVELOPE_KEY ?? "";
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(envelopeKey) ||
    Buffer.from(envelopeKey, "base64url").length !== 32 ||
    Buffer.from(envelopeKey, "base64url").toString("base64url") !== envelopeKey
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
          ((key.endsWith("DATABASE_URL") && key !== "INVITATION_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.INVITATION_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.INVITATION_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? { ...config, envelopeKey } : null;
  } catch {
    return null;
  }
}
