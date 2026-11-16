import { accountBoundedJson } from "./account-browser-http";
import { validateAccountPreparation } from "./account-response-contract";
import { ACCOUNT_SESSION_ENDPOINT, validateAccountSessionReply } from "./account-session-contract";

export class AccountSessionCheckFailed extends Error {
  constructor(readonly requestAttempted: boolean) {
    super("The account-session check could not be completed.");
  }
}

/** Explicit preparation and one fixed POST; no Auth token, caller-selected identity or automatic retry. */
export async function requestAccountSession(signal: AbortSignal) {
  let attempted = false;
  try {
    const preparation = await accountBoundedJson(
      "/api/account/csrf",
      { method: "GET" },
      signal,
      8000,
    );
    const { csrf } = validateAccountPreparation(preparation.status, preparation.body);
    if (signal.aborted) throw new AccountSessionCheckFailed(false);
    attempted = true;
    const response = await accountBoundedJson(
      ACCOUNT_SESSION_ENDPOINT,
      {
        method: "POST",
        body: new URLSearchParams({ csrf }),
      },
      signal,
      30000,
    );
    return validateAccountSessionReply(response.status, response.body);
  } catch {
    throw new AccountSessionCheckFailed(attempted);
  }
}
