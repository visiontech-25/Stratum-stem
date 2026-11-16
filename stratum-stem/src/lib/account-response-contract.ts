import { ACCOUNT_RECOVERY_MESSAGE } from "./account-recovery-contract";

// Browser-safe protocol only. No Auth SDK, environment reads, cookies or server crypto.
export const ACCOUNT_COMMANDS = {
  password: "/api/account/password",
  signup: "/api/account/signup",
  resend: "/api/account/resend",
  recover: "/api/account/recovery/request",
  google: "/api/account/google",
  callback: "/auth/callback",
  logout: "/api/account/logout",
} as const;
export type AccountCommand = keyof typeof ACCOUNT_COMMANDS;
export const ACCOUNT_RESEND_MESSAGE =
  "If confirmation resend can proceed, use the newest confirmation email in this browser within ten minutes. Delivery is not confirmed. No customer account or terms acceptance has been created.";

export class AccountResponseInvalid extends Error {
  constructor() {
    super("The account response could not be verified.");
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AccountResponseInvalid();
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, fields: readonly string[]): void {
  if (
    Object.keys(value).length !== fields.length ||
    fields.some((field) => !Object.hasOwn(value, field))
  )
    throw new AccountResponseInvalid();
}

export function accountCommandEndpoint(command: AccountCommand): string {
  if (!Object.hasOwn(ACCOUNT_COMMANDS, command)) throw new AccountResponseInvalid();
  return ACCOUNT_COMMANDS[command];
}

export function validateAccountPreparation(status: number, body: unknown) {
  const value = record(body);
  exact(value, ["csrf", "captchaSiteKey", "captchaBinding"]);
  if (
    status !== 200 ||
    typeof value.csrf !== "string" ||
    !/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(value.csrf) ||
    typeof value.captchaSiteKey !== "string" ||
    !/^[A-Za-z0-9_-]{20,128}$/.test(value.captchaSiteKey) ||
    typeof value.captchaBinding !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.captchaBinding)
  )
    throw new AccountResponseInvalid();
  return {
    csrf: value.csrf,
    captchaSiteKey: value.captchaSiteKey,
    captchaBinding: value.captchaBinding,
  };
}

export type AccountReply =
  | { state: "identity_verified"; next: "/account" }
  | { state: "confirmation_requested" }
  | { state: "recovery_requested" }
  | { state: "provider_redirect"; url: string }
  | { state: "signed_out"; sessionDenied: true; provider: "acknowledged"; next: "/login" }
  | { state: "denied" }
  | { state: "cleanup"; provider: "provider_acknowledged" | "unknown" }
  | { state: "logout_unconfirmed"; sessionDenied: true; provider: "unknown" };

/** Expected origins for Google come from trusted page configuration, not from this reply. */
export function validateAccountReply(
  command: AccountCommand,
  status: number,
  body: unknown,
  origins?: { appOrigin: string; supabaseOrigin: string },
): AccountReply {
  accountCommandEndpoint(command);
  const value = record(body);
  if (Object.hasOwn(value, "error")) {
    if (
      status === 503 &&
      value.error === "Account access could not be completed." &&
      command !== "google" &&
      command !== "logout"
    ) {
      exact(value, ["error", "cleanup"]);
      if (value.cleanup !== "provider_acknowledged" && value.cleanup !== "unknown")
        throw new AccountResponseInvalid();
      return { state: "cleanup", provider: value.cleanup };
    }
    if (
      status === 503 &&
      command === "logout" &&
      value.error === "Session access is denied, but provider logout is not confirmed."
    ) {
      exact(value, ["error", "sessionDenied", "provider"]);
      if (value.sessionDenied !== true || value.provider !== "unknown")
        throw new AccountResponseInvalid();
      return { state: "logout_unconfirmed", sessionDenied: true, provider: "unknown" };
    }
    exact(value, ["error"]);
    const allowed = [400, 401, 403, 405, 409, 413, 415, 429, 503];
    if (
      !allowed.includes(status) ||
      value.error !==
        (status === 503
          ? "Account access is unavailable."
          : "This account request could not be accepted.")
    )
      throw new AccountResponseInvalid();
    return { state: "denied" };
  }
  if ((command === "password" || command === "callback") && status === 200) {
    exact(value, ["state", "next"]);
    if (value.state !== "identity_verified" || value.next !== "/account")
      throw new AccountResponseInvalid();
    return { state: "identity_verified", next: "/account" };
  }
  if (command === "signup" && status === 202) {
    exact(value, ["state", "message"]);
    if (
      value.state !== "confirmation_requested" ||
      value.message !==
        "If signup can proceed, use the confirmation email in this browser within ten minutes. No customer account or terms acceptance has been created."
    )
      throw new AccountResponseInvalid();
    return { state: "confirmation_requested" };
  }
  if (command === "resend" && status === 202) {
    exact(value, ["state", "message"]);
    if (value.state !== "confirmation_requested" || value.message !== ACCOUNT_RESEND_MESSAGE)
      throw new AccountResponseInvalid();
    return { state: "confirmation_requested" };
  }
  if (command === "recover" && status === 202) {
    exact(value, ["state", "message"]);
    if (value.state !== "recovery_requested" || value.message !== ACCOUNT_RECOVERY_MESSAGE)
      throw new AccountResponseInvalid();
    return { state: "recovery_requested" };
  }
  if (command === "logout" && status === 200) {
    exact(value, ["state", "sessionDenied", "provider", "next"]);
    if (
      value.state !== "signed_out" ||
      value.sessionDenied !== true ||
      value.provider !== "acknowledged" ||
      value.next !== "/login"
    )
      throw new AccountResponseInvalid();
    return { state: "signed_out", sessionDenied: true, provider: "acknowledged", next: "/login" };
  }
  if (command === "google" && status === 200) {
    exact(value, ["state", "url"]);
    if (
      value.state !== "provider_redirect" ||
      typeof value.url !== "string" ||
      value.url.length > 8192 ||
      !origins
    )
      throw new AccountResponseInvalid();
    try {
      const url = new URL(value.url);
      const callback = new URL(url.searchParams.get("redirect_to") ?? "");
      const single = (key: string) => url.searchParams.getAll(key).length === 1;
      if (
        url.origin !== origins.supabaseOrigin ||
        url.pathname !== "/auth/v1/authorize" ||
        url.username ||
        url.password ||
        url.hash ||
        !single("provider") ||
        url.searchParams.get("provider") !== "google" ||
        !single("redirect_to") ||
        !single("code_challenge") ||
        !single("code_challenge_method") ||
        !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("code_challenge") ?? "") ||
        url.searchParams.get("code_challenge_method") !== "s256" ||
        callback.origin !== origins.appOrigin ||
        callback.pathname !== "/auth/callback" ||
        callback.username ||
        callback.password ||
        callback.hash ||
        [...callback.searchParams.keys()].length !== 2 ||
        callback.searchParams.getAll("binding").length !== 1 ||
        callback.searchParams.getAll("sb_flow_id").length !== 1 ||
        !/^[A-Za-z0-9_-]{43}$/.test(callback.searchParams.get("binding") ?? "") ||
        !/^[A-Za-z0-9_-]{8,64}$/.test(callback.searchParams.get("sb_flow_id") ?? "")
      )
        throw new AccountResponseInvalid();
      return { state: "provider_redirect", url: url.href };
    } catch {
      throw new AccountResponseInvalid();
    }
  }
  throw new AccountResponseInvalid();
}
