import { accountBoundedJson } from "./account-browser-http";
import {
  AccountResponseInvalid,
  accountCommandEndpoint,
  validateAccountPreparation,
  validateAccountReply,
} from "./account-response-contract";

export type AccountInitiation = "password" | "signup" | "resend" | "recover" | "google";
export type AccountPreparation = ReturnType<typeof validateAccountPreparation>;
export type AccountCaptchaTokens = { application?: string; hosted?: string };
/** Email/password input; fullName is an optional, untrusted signup display hint (1–120 characters). */
export type AccountCredentials = { email: string; password: string; fullName?: string };
export type AccountInitiationFields =
  AccountCredentials | { email: string; password?: never; fullName?: never };

export class AccountInitiationFailed extends Error {
  constructor(readonly mutationAttempted: boolean) {
    super(
      mutationAttempted
        ? "The account request result is unknown. Do not automatically retry."
        : "The account request could not be prepared. No account mutation request was sent.",
    );
  }
}

export async function prepareAccountInitiation(signal: AbortSignal): Promise<AccountPreparation> {
  try {
    const reply = await accountBoundedJson(
      "/api/account/csrf",
      { method: "GET", headers: { Accept: "application/json" } },
      signal,
      8_000,
    );
    return validateAccountPreparation(reply.status, reply.body);
  } catch {
    throw new AccountInitiationFailed(false);
  }
}

function token(value: string | undefined): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,2048}$/.test(value))
    throw new AccountResponseInvalid();
  return value;
}

/** Token acquisition and clearing visible password fields happen in the explicit control, before this call. */
export async function submitAccountInitiation(
  command: AccountInitiation,
  preparation: AccountPreparation,
  credentials: AccountInitiationFields | undefined,
  tokens: AccountCaptchaTokens,
  origins: { appOrigin: string; supabaseOrigin: string },
  signal: AbortSignal,
  onMutationAttempt: () => void,
) {
  let mutationAttempted = false;
  try {
    if (!["password", "signup", "resend", "recover", "google"].includes(command) || signal.aborted)
      throw new AccountResponseInvalid();
    validateAccountPreparation(200, preparation);
    const fields = new URLSearchParams({ csrf: preparation.csrf });
    if (command !== "google") {
      if (
        !credentials ||
        typeof credentials.email !== "string" ||
        !credentials.email.trim() ||
        credentials.email.length > 320
      )
        throw new AccountResponseInvalid();
      fields.set("email", credentials.email.trim());
      if (command === "resend" || command === "recover") {
        // Reject credential/metadata extras for email-only resend/recovery without accessing a password.
        if (Object.keys(credentials).length !== 1 || !Object.hasOwn(credentials, "email"))
          throw new AccountResponseInvalid();
      } else {
        if (
          typeof credentials.password !== "string" ||
          !credentials.password ||
          credentials.password.length > 1024 ||
          (command === "signup" && credentials.password.length < 12)
        )
          throw new AccountResponseInvalid();
        fields.set("password", credentials.password); // Existing passwords are never trimmed or rewritten.
        if (command === "signup" && credentials.fullName !== undefined) {
          const name = credentials.fullName.trim();
          if (!name || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name))
            throw new AccountResponseInvalid();
          fields.set("full_name", name);
        }
      }
      fields.set("auth_captcha", token(tokens.hosted));
    }
    if (command !== "password") fields.set("captcha", token(tokens.application));
    if (
      ((command === "signup" || command === "resend" || command === "recover") &&
        tokens.application === tokens.hosted) ||
      (command === "google" && (credentials !== undefined || tokens.hosted !== undefined)) ||
      (command === "password" && tokens.application !== undefined)
    )
      throw new AccountResponseInvalid();
    mutationAttempted = true;
    onMutationAttempt();
    const reply = await accountBoundedJson(
      accountCommandEndpoint(command),
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body: fields,
      },
      signal,
      30_000,
    );
    const result = validateAccountReply(command, reply.status, reply.body, origins);
    // Existing browser cookies can block email, registration and Google alike.
    // Only a validated denial may direct the user to check their current session.
    if (result.state === "denied" && reply.status === 409)
      return { state: "session_conflict" } as const;
    if (command === "google" && result.state === "denied") {
      if (reply.status === 429) return { state: "rate_limited" } as const;
      if (reply.status === 503) return { state: "google_unavailable" } as const;
      return { state: "google_denied" } as const;
    }
    return result;
  } catch {
    throw new AccountInitiationFailed(mutationAttempted);
  }
}
