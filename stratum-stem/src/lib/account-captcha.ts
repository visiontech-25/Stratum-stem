import "server-only";

import { createHmac } from "node:crypto";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { AccountRequestDenied, accountBodyBytes } from "./account-request-security";
import { validateAccountCaptcha } from "./account-captcha-validation";

export function accountCaptchaBinding(
  configuration: AccountRuntimeConfiguration,
  csrf: string,
): string {
  return createHmac("sha256", configuration.csrfSecret)
    .update(`stratum-account-captcha-v1:${csrf}`)
    .digest("hex");
}

/** The application's token is consumed HERE only. A separate token is forwarded to hosted Auth. */
export async function requireAccountCaptcha(
  configuration: AccountRuntimeConfiguration,
  token: string,
  action: "account_signup" | "account_resend" | "account_google" | "account_recover",
  csrf: string,
  network: string,
): Promise<void> {
  if (!/^[A-Za-z0-9_.-]{1,2048}$/.test(token)) throw new AccountRequestDenied(400);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(4000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        secret: configuration.turnstileSecret,
        response: token,
        remoteip: network,
      }),
    });
    if (!response.ok) throw new AccountRequestDenied(503);
    const bytes = await accountBodyBytes(response.body, 4096, 4000, 503);
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    validateAccountCaptcha(
      result,
      new URL(configuration.appOrigin).hostname,
      action,
      accountCaptchaBinding(configuration, csrf),
    );
  } catch (error) {
    if (error instanceof AccountRequestDenied) throw error;
    throw new AccountRequestDenied(503);
  }
}
