import "server-only";

import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { AccountRequestDenied } from "./account-request-security";

export type CustomerForwardingConfiguration = Readonly<{ origin: string; ingressKey: string }>;
const gates = [
  "ACCOUNT_CUSTOMER_CONTRACT_REVIEWED",
  "ACCOUNT_CUSTOMER_INGRESS_REVIEWED",
  "ACCOUNT_CUSTOMER_BACKEND_ISOLATION_REVIEWED",
  "ACCOUNT_CUSTOMER_SQL_REVIEWED",
  "ACCOUNT_CUSTOMER_LEGAL_SAFEGUARDING_REVIEWED",
  "ACCOUNT_CUSTOMER_REVOCATION_REVIEWED",
] as const;

/** Fixed admin-site function ingress only. Contains no database, staff or provider credential. */
export function customerForwardingConfiguration(
  env: NodeJS.ProcessEnv,
  account: AccountRuntimeConfiguration,
): CustomerForwardingConfiguration {
  try {
    if (!gates.every((gate) => env[gate] === "true")) throw new Error();
    const origin = new URL(env.ACCOUNT_CUSTOMER_BACKEND_ORIGIN ?? "");
    const ingressKey = env.ACCOUNT_CUSTOMER_INGRESS_KEY ?? "";
    if (
      origin.protocol !== "https:" ||
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      origin.origin === account.appOrigin ||
      origin.origin === account.supabaseUrl ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(ingressKey)
    )
      throw new Error();
    return Object.freeze({ origin: origin.origin, ingressKey });
  } catch {
    throw new AccountRequestDenied(503);
  }
}
