import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import { adminRuntimeCredentialConflict } from "../../../lib/admin-runtime-boundary";
import { customerConfiguration, type CustomerConfiguration } from "./customer-configuration.js";
import { CustomerDenied } from "./http.js";

/** Isolated customer-only obligation configuration; policy is resolved natively, not from environment JSON.
 * Reminder permission is independently default off and never enables an ordinary payment operation.
 */
export type PaymentCustomerConfiguration = CustomerConfiguration &
  Readonly<{ remindersReviewed: boolean }>;
/** Reuses strict existing customer TLS/Auth/budget/fence parsing with a separate credential namespace.
 * @param environment Actual function environment; unknown policy/Till/period facts have no defaults.
 * @returns Reviewed isolated configuration or throws CustomerDenied before network activity.
 * @remarks The projected parser input does not establish runtime isolation. Actual conflicting authority
 * is rejected first; separate Free-host isolation and policy reviews are mandatory and remain disabled.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function paymentCustomerConfiguration(
  environment: NodeJS.ProcessEnv,
): PaymentCustomerConfiguration {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    !Object.entries(environment).every(
      ([key, value]) =>
        !adminRuntimeCredentialConflict(
          environment,
          key,
          value,
          !Boolean(
            !value ||
            (!(key.endsWith("DATABASE_URL") && key !== "PAYMENT_CUSTOMER_DATABASE_URL") &&
              (!/(?:SERVICE_ROLE|SECRET_KEYS?|BUILD_HOOK|DEPLOY_TOKEN|PAYSTACK|RESEND|BREVO|SMTP|MQTT_PUBLISH|CRON_SECRET)/i.test(
                key,
              ) ||
                key === "PAYMENT_CUSTOMER_PAYSTACK_PROJECTION_SQL_REVIEWED") &&
              !/^(?:CUSTOMER_|CREDENTIAL_)/.test(key)),
          ),
        ),
    )
  )
    throw new CustomerDenied();
  if (
    environment.PAYMENT_CUSTOMER_POLICY_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_OBLIGATION_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_BILLING_PROJECTION_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_PAYSTACK_PROJECTION_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_LIFECYCLE_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_NATIVE_POLICY_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_RECEIPT_PREFERENCES_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_OVERDUE_EVIDENCE_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_TRANSFER_RESOLUTION_SQL_REVIEWED !== "true" ||
    environment.PAYMENT_CUSTOMER_POLICY_JSON
  )
    throw new CustomerDenied();
  const projected: NodeJS.ProcessEnv = {
    NODE_ENV: environment.NODE_ENV,
    APP_ORIGIN: environment.APP_ORIGIN,
    ADMIN_RUNTIME_MODEL: environment.ADMIN_RUNTIME_MODEL,
    ADMIN_SHARED_RUNTIME_REVIEWED: environment.ADMIN_SHARED_RUNTIME_REVIEWED,
    ADMIN_DATABASE_TLS_REVIEWED: environment.ADMIN_DATABASE_TLS_REVIEWED,
    ADMIN_PUBLIC_BOUNDARY_REVIEWED: environment.ADMIN_PUBLIC_BOUNDARY_REVIEWED,
    RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED: environment.RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED,
  };
  for (const [key, value] of Object.entries(environment))
    if (
      key.startsWith("PAYMENT_CUSTOMER_") &&
      key !== "PAYMENT_CUSTOMER_PAYSTACK_PROJECTION_SQL_REVIEWED"
    )
      projected[key.replace(/^PAYMENT_CUSTOMER_/, "CUSTOMER_")] = value;
  try {
    return Object.freeze({
      ...customerConfiguration(projected),
      remindersReviewed:
        environment.PAYMENT_CUSTOMER_REMINDERS_SQL_REVIEWED === "true" &&
        environment.PAYMENT_CUSTOMER_REMINDERS_PRIVACY_REVIEWED === "true",
    });
  } catch {
    throw new CustomerDenied();
  }
}
