import {
  AccountResponseInvalid,
  accountCommandEndpoint,
  validateAccountPreparation,
  validateAccountReply,
} from "./account-response-contract";
import { accountBoundedJson } from "./account-browser-http";

const PREPARATION_ENDPOINT = "/api/account/csrf";
export class AccountContinuationFailed extends Error {
  constructor(readonly mutationAttempted: boolean) {
    super(
      mutationAttempted
        ? "The sign-in result is unknown. Do not automatically retry this callback."
        : "Account continuation could not be prepared. No callback exchange was requested.",
    );
  }
}

/** Only called by an explicit user action. Browser forms never provide code, binding or flow ID. */
export async function continueAccountCallback(signal: AbortSignal, onMutationAttempt: () => void) {
  let mutationAttempted = false;
  try {
    const prepared = await accountBoundedJson(
      PREPARATION_ENDPOINT,
      { method: "GET", headers: { Accept: "application/json" } },
      signal,
      8_000,
    );
    const { csrf } = validateAccountPreparation(prepared.status, prepared.body);
    if (signal.aborted) throw new AccountResponseInvalid();
    const body = new URLSearchParams({ csrf });
    mutationAttempted = true;
    onMutationAttempt();
    const reply = await accountBoundedJson(
      accountCommandEndpoint("callback"),
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body,
      },
      signal,
      30_000,
    );
    return validateAccountReply("callback", reply.status, reply.body);
  } catch {
    throw new AccountContinuationFailed(mutationAttempted);
  }
}
