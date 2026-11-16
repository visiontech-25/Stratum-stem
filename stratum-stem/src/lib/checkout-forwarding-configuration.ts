import "server-only";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import type { PaymentForwardingConfiguration } from "./payment-forwarding-configuration";
import { AccountRequestDenied } from "./account-request-security";
/** Parses only the narrow fixed checkout ingress; the public application holds no SQL/provider credentials.
 * @param environment Server-only inventory with genuine default-off contract/account/isolation reviews.
 * @param account Existing customer Auth/fence/budget configuration.
 * @returns Fixed admin origin and narrow ingress key or throws before Auth/network.
 */
export function checkoutForwardingConfiguration(
  environment: NodeJS.ProcessEnv,
  account: AccountRuntimeConfiguration,
): PaymentForwardingConfiguration {
  try {
    if (
      [
        "ACCOUNT_CHECKOUT_CONTRACT_REVIEWED",
        "ACCOUNT_CHECKOUT_INGRESS_REVIEWED",
        "ACCOUNT_CHECKOUT_BACKEND_ISOLATION_REVIEWED",
        "ACCOUNT_CHECKOUT_SQL_REVIEWED",
        "ACCOUNT_CHECKOUT_ACCOUNT_METHODS_REVIEWED",
        "ACCOUNT_CHECKOUT_RECOVERY_REVIEWED",
        "ACCOUNT_CHECKOUT_NATIVE_POLICY_REVIEWED",
      ].some((key) => environment[key] !== "true")
    )
      throw new Error();
    const url = new URL(environment.ACCOUNT_CHECKOUT_BACKEND_ORIGIN ?? ""),
      ingressKey = environment.ACCOUNT_CHECKOUT_INGRESS_KEY ?? "";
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
    return { origin: url.origin, ingressKey, remindersReviewed: false };
  } catch {
    throw new AccountRequestDenied(503);
  }
}
