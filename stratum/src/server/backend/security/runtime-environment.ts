import { adminRuntimeCredentialConflict } from "../../../lib/admin-runtime-boundary";

/** Rejects unrelated runtime authority before a backend function constructs clients.
 * @param environment Actual runtime environment; values are checked but never returned or logged.
 * @param kind The sole restricted database/receipt credential set this function may use.
 * @returns Whether no recognized conflicting authority is configured.
 * @remarks Isolated mode retains the original conflicts below. Explicit reviewed shared admin mode
 * admits declared admin credentials; compromised shared code can access them. Neither mode is hosting proof.
 * @example backendEnvironmentAllowed(process.env, "customer")
 */
export function backendEnvironmentAllowed(
  environment: Readonly<Record<string, string | undefined>>,
  kind: "customer" | "credential",
): boolean {
  const allowedDatabase = kind === "customer" ? "CUSTOMER_DATABASE_URL" : "CREDENTIAL_DATABASE_URL";
  return Object.entries(environment).every(
    ([key, value]) =>
      !adminRuntimeCredentialConflict(
        environment,
        key,
        value,
        (() => {
          if (!value) return false;
          if (key.endsWith("DATABASE_URL") && key !== allowedDatabase) return true;
          if (
            /(?:SERVICE_ROLE|SECRET_KEYS?|BUILD_HOOK|DEPLOY_TOKEN|PAYSTACK|RESEND|BREVO|SMTP|MQTT_PUBLISH|CRON_SECRET)/i.test(
              key,
            )
          )
            return true;
          if (kind === "customer" && /^CREDENTIAL_/.test(key)) return true;
          if (kind === "credential" && /^CUSTOMER_/.test(key)) return true;
          return false;
        })(),
      ),
  );
}
