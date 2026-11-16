import { accountBoundedJson } from "./account-browser-http";
import { validateAccountPreparation } from "./account-response-contract";
import { accountRecoveryPassword, validateAccountRecoveryReply } from "./account-recovery-contract";

/** Local attempt evidence only; cancellation does not prove rollback of exchange or password work. */
export class AccountRecoveryRequestFailure extends Error {
  constructor(readonly attempted: boolean) {
    super("Recovery request not confirmed.");
  }
}

/** Prepares signed CSRF, then submits one same-origin recovery completion with no code or token.
 * @param input A random request UUID and new password of 12–128 characters; no identity fields.
 * @param signal Bounds browser waits only. No mutation is retried after an uncertain response.
 * @param onAttempt Records the attempt immediately before dispatch; may deny an expired control.
 * @returns Validated exchange/credential evidence, not a recovered login or delivery confirmation.
 */
export async function requestAccountRecovery(
  input: unknown,
  signal: AbortSignal,
  onAttempt: () => void,
) {
  let attempted = false;
  try {
    const command = accountRecoveryPassword.parse(input);
    const prepared = await accountBoundedJson(
      "/api/account/csrf",
      { method: "GET", headers: { Accept: "application/json" } },
      signal,
      8000,
    );
    const { csrf } = validateAccountPreparation(prepared.status, prepared.body);
    if (signal.aborted) throw new AccountRecoveryRequestFailure(false);
    const body = new URLSearchParams({ csrf, command: JSON.stringify(command) });
    onAttempt();
    attempted = true;
    const response = await accountBoundedJson(
      "/api/account/recovery/complete",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body,
      },
      signal,
      110000,
    );
    return validateAccountRecoveryReply(response.status, response.body);
  } catch {
    throw new AccountRecoveryRequestFailure(attempted);
  }
}
