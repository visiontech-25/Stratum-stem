import { accountBoundedJson } from "./account-browser-http";
import { validateAccountPreparation } from "./account-response-contract";
import {
  accountCredentialInput,
  validateAccountCredentialReply,
  type AccountCredentialInput,
} from "./account-credential-contract";

/** Preparation/attempt evidence only, not proof that server/provider work did or did not commit. */
export class AccountCredentialRequestFailure extends Error {
  constructor(readonly attempted: boolean) {
    super("Credential request not confirmed.");
  }
}
/** Explicit CSRF preparation followed by one fixed credential POST; never retries a mutation.
 * @param input Local form data. Secrets are sent only to the same-origin account BFF.
 * @param signal Cancellation bounds local waits, not server/provider effects.
 * @param onAttempt Synchronous retained-controller marker immediately before the POST.
 */
export async function requestAccountCredential(
  input: Exclude<AccountCredentialInput, { kind: "recovery_password" }>,
  signal: AbortSignal,
  onAttempt: () => void,
) {
  let attempted = false;
  try {
    const command = accountCredentialInput.parse(input);
    if (command.kind === "recovery_password") throw new AccountCredentialRequestFailure(false);
    const preparation = await accountBoundedJson(
      "/api/account/csrf",
      { method: "GET" },
      signal,
      8000,
    );
    const { csrf } = validateAccountPreparation(preparation.status, preparation.body);
    if (signal.aborted) throw new AccountCredentialRequestFailure(false);
    const endpoint =
      command.kind === "password"
        ? "/api/account/credentials/password"
        : "/api/account/credentials/reauthenticate";
    const body = new URLSearchParams({ csrf, command: JSON.stringify(command) });
    onAttempt();
    attempted = true;
    const response = await accountBoundedJson(endpoint, { method: "POST", body }, signal, 110000);
    return validateAccountCredentialReply(response.status, response.body, command.kind);
  } catch {
    throw new AccountCredentialRequestFailure(attempted);
  }
}
