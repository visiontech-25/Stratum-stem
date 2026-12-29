import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Isolated IoT runtime values; never serialize this object or pass it to client components. */
export type IotConfiguration = StaffRuntimeConfiguration & {
  envelopeKey: string;
  liveKey: string;
  capability: "admin" | "reader";
};
/** Parse one isolated IoT capability using the established staff/TLS configuration contract.
 * @param environment Server runtime variables; actual values are configured by the operator, never by a public request.
 * @param capability Admin management or signed public acquisition, with distinct database logins.
 * @returns Reviewed configuration, or null. No network operation or review flag is enabled by parsing.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readIotConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
  capability: "admin" | "reader",
): IotConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  const prefix = capability === "admin" ? "IOT_ADMIN" : "IOT_READER";
  if (
    ["IOT_SQL_REVIEWED", "IOT_PROCESS_ISOLATION_REVIEWED", "IOT_BROKER_ACL_REVIEWED"].some(
      (name) => !adminReviewComplete(environment, name),
    )
  )
    return null;
  if (
    Object.entries(environment).some(([name, value]) =>
      adminRuntimeCredentialConflict(
        environment,
        name,
        value,
        Boolean(
          value &&
          ((name.endsWith("DATABASE_URL") && name !== `${prefix}_DATABASE_URL`) ||
            /SERVICE_ROLE|DEPLOY_TOKEN|BUILD_HOOK|MQTT_PUBLISH|PAYSTACK|SMTP|BREVO/.test(name)),
        ),
      ),
    )
  )
    return null;
  const envelopeKey = environment.IOT_ENVELOPE_KEY ?? "",
    liveKey = environment.IOT_LIVE_KEY ?? "";
  if (
    envelopeKey === liveKey ||
    ![envelopeKey, liveKey].every(
      (value) =>
        /^[A-Za-z0-9_-]{43}$/.test(value) &&
        Buffer.from(value, "base64url").toString("base64url") === value,
    )
  )
    return null;
  try {
    const configuration = readStaffRuntimeConfiguration({
      ...environment,
      STAFF_DATABASE_URL: environment[`${prefix}_DATABASE_URL`],
      STAFF_DATABASE_CA_PEM: environment[`${prefix}_DATABASE_CA_PEM`],
    });
    return configuration.state === "enabled"
      ? { ...configuration, envelopeKey, liveKey, capability }
      : null;
  } catch {
    return null;
  }
}
