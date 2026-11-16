import "server-only";

import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { AccountRequestDenied } from "./account-request-security";

export type AccountCredentialConfiguration = Readonly<{ origin: string; ingressKey: string }>;
const gates = [
  "CONTRACT",
  "INGRESS",
  "BACKEND_ISOLATION",
  "SQL",
  "PROVIDER_PASSWORD",
  "PUBLIC_EXCLUSIONS",
  "RECEIPT_CAPABILITY",
  "REVOCATION",
  "RETENTION",
  "ACTION_BINDING",
] as const;
/** Returns only a fixed admin-site function ingress capability, never privileged database/provider keys.
 * Missing distinct reviews deny before Auth construction or any backend/provider/store side effects.
 * @throws AccountRequestDenied for missing gates or malformed/non-distinct HTTPS origin and key.
 */
export function accountCredentialConfiguration(
  env: Readonly<Record<string, string | undefined>>,
  account: AccountRuntimeConfiguration,
): AccountCredentialConfiguration {
  if (!gates.every((gate) => env[`ACCOUNT_CREDENTIAL_${gate}_REVIEWED`] === "true"))
    throw new AccountRequestDenied(503);
  try {
    const url = new URL(env.ACCOUNT_CREDENTIAL_BACKEND_ORIGIN ?? "");
    const ingressKey = env.ACCOUNT_CREDENTIAL_INGRESS_KEY ?? "";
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
    return Object.freeze({ origin: url.origin, ingressKey });
  } catch {
    throw new AccountRequestDenied(503);
  }
}
