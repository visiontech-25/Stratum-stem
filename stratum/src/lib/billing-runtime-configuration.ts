import { sharedSupabaseDatabaseEnvironment } from "./supabase-database-configuration";
import { adminReviewComplete, adminRuntimeCredentialConflict } from "./admin-runtime-boundary";
import "server-only";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "./staff-runtime-configuration";

/** Separate default-off review for the new sheet/cost slice; old reconciliation reviews never enable it.
 * @param environment Server-only review inventory; does not establish authority or runtime verification.
 * @returns True only for an explicit genuine sheet/SQL/cost/privacy review acknowledgement.
 */
export function billingSheetReviewed(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return environment.BILLING_SHEET_COSTS_REVIEWED === "true";
}

/** Requires the separate completed-refund migration and actual account-evidence reviews.
 * @param environment Server review flags only; setting a flag is not review evidence or native authority.
 * @returns False by default. Existing billing runtime/identity/MFA admission is also required.
 */
export function billingCompletedRefundReviewed(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return (
    environment.BILLING_COMPLETED_REFUND_SQL_REVIEWED === "true" &&
    environment.BILLING_REFUND_EVIDENCE_REVIEWED === "true"
  );
}

/** Isolated reconciliation SQL; actual Till or retained provider evidence, no provider/mail/general DB authority.
 * @param environment Actual server-only runtime inventory. Reviews and period rule have no defaults.
 * @returns Enabled dedicated configuration or null before network work. Parsing is not hosted-isolation evidence.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readBillingRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (
    [
      "BILLING_SQL_REVIEWED",
      "BILLING_PROCESS_ISOLATION_REVIEWED",
      "BILLING_MFA_BINDING_REVIEWED",
      "BILLING_TILL_RECONCILIATION_REVIEWED",
      "BILLING_CONFLICT_REVIEWED",
      "BILLING_PERIOD_POLICY_REVIEWED",
      "BILLING_NOTICE_REVIEWED",
      "BILLING_OWNED_PROJECTION_SQL_REVIEWED",
      "BILLING_PROVIDER_ACTIVATION_SQL_REVIEWED",
      "BILLING_LIFECYCLE_PROJECTION_SQL_REVIEWED",
      "BILLING_SETTINGS_SQL_REVIEWED",
      "BILLING_DELIVERY_EVIDENCE_PROJECTION_SQL_REVIEWED",
      "BILLING_RECEIPT_PREFERENCES_SQL_REVIEWED",
      "BILLING_LATE_TRANSFER_SQL_REVIEWED",
      "BILLING_LATE_TRANSFER_POLICY_REVIEWED",
      "BILLING_TRANSFER_RESOLUTION_SQL_REVIEWED",
      "BILLING_REFUND_POLICY_REVIEWED",
      "BILLING_REFUND_EVIDENCE_REVIEWED",
    ].some((key) => !adminReviewComplete(environment, key)) ||
    environment.BILLING_PERIOD_RULE !== "reviewed_explicit_calendar_month"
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
          ((key.endsWith("DATABASE_URL") && key !== "BILLING_DATABASE_URL") ||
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
      STAFF_DATABASE_URL: environment.BILLING_DATABASE_URL,
      STAFF_DATABASE_CA_PEM: environment.BILLING_DATABASE_CA_PEM,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}
