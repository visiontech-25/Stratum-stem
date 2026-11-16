import "server-only";
import { AccountRequestDenied } from "./account-request-security";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";

/** Fixed obligation/owned-choice backend ingress; no SQL, staff or provider credential.
 * remindersReviewed is configuration availability only, never consent or identity authority.
 */
export type PaymentForwardingConfiguration = Readonly<{
  origin: string;
  ingressKey: string;
  remindersReviewed: boolean;
}>;
/** Parses explicit isolated admin-origin ingress; missing policy/native/contract review fails closed before Auth.
 * @param environment Server environment, never exposed to the browser.
 * @param account Enabled existing customer Auth/budget/fence configuration.
 * @returns Fixed HTTPS backend origin and narrow ingress credential or throws AccountRequestDenied.
 */
export function paymentForwardingConfiguration(
  environment: NodeJS.ProcessEnv,
  account: AccountRuntimeConfiguration,
): PaymentForwardingConfiguration {
  try {
    if (
      ![
        "ACCOUNT_PAYMENT_CONTRACT_REVIEWED",
        "ACCOUNT_PAYMENT_INGRESS_REVIEWED",
        "ACCOUNT_PAYMENT_BACKEND_ISOLATION_REVIEWED",
        "ACCOUNT_PAYMENT_SQL_REVIEWED",
        "ACCOUNT_PAYMENT_POLICY_REVIEWED",
        "ACCOUNT_PAYMENT_BILLING_PROJECTION_REVIEWED",
        "ACCOUNT_PAYMENT_PAYSTACK_PROJECTION_REVIEWED",
        "ACCOUNT_PAYMENT_LIFECYCLE_REVIEWED",
        "ACCOUNT_PAYMENT_NATIVE_POLICY_REVIEWED",
        "ACCOUNT_PAYMENT_RECEIPT_PREFERENCES_REVIEWED",
        "ACCOUNT_PAYMENT_OVERDUE_EVIDENCE_REVIEWED",
        "ACCOUNT_PAYMENT_TRANSFER_RESOLUTION_REVIEWED",
      ].every((key) => environment[key] === "true")
    )
      throw new Error();
    const url = new URL(environment.ACCOUNT_PAYMENT_BACKEND_ORIGIN ?? ""),
      ingressKey = environment.ACCOUNT_PAYMENT_INGRESS_KEY ?? "";
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.origin === account.appOrigin ||
      url.origin === account.supabaseUrl ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(ingressKey)
    )
      throw new Error();
    return Object.freeze({
      origin: url.origin,
      ingressKey,
      remindersReviewed:
        environment.ACCOUNT_PAYMENT_REMINDERS_SQL_REVIEWED === "true" &&
        environment.ACCOUNT_PAYMENT_REMINDERS_PRIVACY_REVIEWED === "true",
    });
  } catch {
    throw new AccountRequestDenied(503);
  }
}
