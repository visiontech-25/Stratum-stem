import "server-only";

import { readAccountRuntimeConfiguration } from "./account-runtime-configuration";
import { accountRecoveryConfiguration } from "./account-recovery-configuration";
import { ACCOUNT_INITIATION_PATH_HEADER } from "./account-initiation-presentation";

/** Configuration-only completion presentation; reads no cookie, handoff, user or provider.
 * @param headers Proxy-hardened document headers. Client supplied path/nonce markers are discarded.
 * @param environment Server-only review/configuration values; none are returned to the browser.
 * @returns True only for the fixed reset document with separate recovery presentation review.
 */
export function accountRecoveryPresentation(
  headers: Pick<Headers, "get">,
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  try {
    if (
      environment.ACCOUNT_RECOVERY_PRESENTATION_REVIEWED !== "true" ||
      headers.get(ACCOUNT_INITIATION_PATH_HEADER) !== "/reset-password" ||
      headers.get("sec-fetch-dest") !== "document" ||
      headers.get("sec-fetch-mode") !== "navigate" ||
      !/^[A-Za-z0-9+/]{32}$/.test(headers.get("x-nonce") ?? "")
    )
      return false;
    const configuration = readAccountRuntimeConfiguration(environment);
    if (
      configuration.state !== "enabled" ||
      headers.get("host") !== new URL(configuration.appOrigin).host
    )
      return false;
    accountRecoveryConfiguration(environment, configuration);
    return true;
  } catch {
    return false;
  }
}
