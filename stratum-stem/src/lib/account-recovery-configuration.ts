import "server-only";

import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { accountCredentialConfiguration } from "./account-credential-configuration";
import { AccountRequestDenied } from "./account-request-security";

/** Requires a distinct recovery extension review before Auth/store/provider work.
 * Includes same-UUID provider/PKCE/OTP provenance, public exclusions and durable denial review.
 * @returns The fixed credential-backend configuration; no credentials are published to clients.
 * @throws AccountRequestDenied when any recovery prerequisite is absent.
 */
export function accountRecoveryConfiguration(
  env: Readonly<Record<string, string | undefined>>,
  account: AccountRuntimeConfiguration,
) {
  const gates = [
    "CONTRACT",
    "PKCE",
    "PROVIDER",
    "SIGNED_OTP",
    "SQL",
    "PUBLIC_EXCLUSIONS",
    "RETENTION",
  ] as const;
  if (!gates.every((gate) => env[`ACCOUNT_RECOVERY_${gate}_REVIEWED`] === "true"))
    throw new AccountRequestDenied(503);
  return accountCredentialConfiguration(env, account);
}
