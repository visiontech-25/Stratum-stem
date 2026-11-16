import { accountBoundedJson } from "./account-browser-http";
import {
  accountCommandEndpoint,
  AccountResponseInvalid,
  validateAccountPreparation,
  validateAccountReply,
} from "./account-response-contract";

export class AccountLogoutFailed extends Error {
  constructor(readonly mutationAttempted: boolean) {
    super(
      mutationAttempted
        ? "Logout outcome is unknown. Do not repeat the submitted request."
        : "Logout could not be prepared. No logout POST was attempted.",
    );
  }
}

/** Explicit only: no password, CAPTCHA token, Auth token, session ID or caller-selected scope. */
export async function requestAccountLogout(signal: AbortSignal, onMutationAttempt: () => void) {
  let attempted = false;
  try {
    const preparation = await accountBoundedJson(
      "/api/account/csrf",
      { method: "GET", headers: { Accept: "application/json" } },
      signal,
      8_000,
    );
    const { csrf } = validateAccountPreparation(preparation.status, preparation.body);
    if (signal.aborted) throw new AccountResponseInvalid();
    attempted = true;
    onMutationAttempt();
    const response = await accountBoundedJson(
      accountCommandEndpoint("logout"),
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body: new URLSearchParams({ csrf }),
      },
      signal,
      30_000,
    );
    const reply = validateAccountReply("logout", response.status, response.body);
    if (
      reply.state !== "signed_out" &&
      reply.state !== "logout_unconfirmed" &&
      reply.state !== "denied"
    )
      throw new AccountResponseInvalid();
    return reply;
  } catch {
    throw new AccountLogoutFailed(attempted);
  }
}
