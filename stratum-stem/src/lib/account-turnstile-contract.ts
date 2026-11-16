// Browser-safe provider contract. No SDK, secrets, environment reads or module-time loading.
export const ACCOUNT_TURNSTILE_SCRIPT =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Explicit single-use widget options; the action binds the exact account or inquiry operation, including recovery. */
export type AccountTurnstileOptions = {
  sitekey: string;
  action:
    | "account_password"
    | "account_signup"
    | "account_resend"
    | "account_recover"
    | "account_google"
    | "inquiry_submit"
    | "inquiry_confirm";
  cData: string;
  execution: "execute";
  appearance: "execute";
  retry: "never";
  "refresh-expired": "never";
  "refresh-timeout": "never";
  "response-field": false;
  callback: (token: string) => void;
  "error-callback": () => true;
  "expired-callback": () => void;
  "timeout-callback": () => void;
};

// Selector arguments are documented; do not depend on undocumented execute overloads.
export type AccountTurnstileApi = {
  ready: (callback: () => void) => void;
  render: (selector: string, options: AccountTurnstileOptions) => string;
  execute: (selector: string) => void;
  reset: (widget: string) => void;
  remove: (widget: string) => void;
};

export class AccountCaptchaUnavailable extends Error {
  constructor() {
    super("Account verification is unavailable. No account request was sent by this step.");
  }
}

export function accountTurnstileApi(value: unknown): AccountTurnstileApi {
  if (
    !value ||
    typeof value !== "object" ||
    ["ready", "render", "execute", "reset", "remove"].some(
      (key) => typeof (value as Record<string, unknown>)[key] !== "function",
    )
  )
    throw new AccountCaptchaUnavailable();
  return value as AccountTurnstileApi;
}
