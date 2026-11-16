import "server-only";

import { createHmac } from "node:crypto";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { accountBodyBytes, AccountRequestDenied } from "./account-request-security";

// One transaction counts every applicable scope, even when another scope is over limit.
// Callback replay claims are consumed only after all quotas allow the attempt; no provider call is retried.
const SCRIPT = `
local denied = false
for i = 1, 3 do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('EXPIRE', KEYS[i], tonumber(ARGV[i * 2])) end
  if count > tonumber(ARGV[i * 2 - 1]) then denied = true end
end
if denied then return 0 end
if #KEYS == 4 then
  if not redis.call('SET', KEYS[4], 'used', 'NX', 'EX', 600) then return 0 end
end
return 1`;

export type AccountAttempt =
  | "password"
  | "signup"
  | "google"
  | "callback"
  | "logout"
  | "session"
  | "customer_read"
  | "customer_onboard"
  | "customer_profile"
  | "customer_accept_terms"
  | "customer_consent"
  | "customer_support"
  | "customer_rights"
  | "customer_revoke_all"
  | "customer_payment_read"
  | "customer_payment_create"
  | "customer_payment_submit"
  | "customer_paystack_initialize"
  | "customer_payment_cancel"
  | "customer_payment_expire"
  | "customer_payment_renew"
  | "customer_payment_receipt_preference"
  | "customer_payment_reminder_read"
  | "customer_payment_reminder_preference"
  | "customer_paystack_recover"
  | "customer_paystack_verify"
  | "credential_reauthenticate"
  | "credential_password"
  | "recover";

export async function requireAccountAttempt(
  configuration: AccountRuntimeConfiguration,
  kind: AccountAttempt,
  network: string,
  subject: string,
  callbackNonce?: string,
  signal?: AbortSignal,
): Promise<void> {
  const digest = (purpose: string, value: string) =>
    createHmac("sha256", configuration.csrfSecret)
      .update(`stratum-account-abuse-v1:${purpose}:${value}`)
      .digest("hex");
  const tag = `{stratum-account-${configuration.abuseNamespace}}`;
  const keys = [
    `${tag}:global`,
    `${tag}:network:${digest("network", network)}`,
    `${tag}:subject:${kind}:${digest(kind, subject)}`,
  ];
  if (callbackNonce !== undefined) {
    if (kind !== "callback" || !/^[A-Za-z0-9_-]{43}$/.test(callbackNonce))
      throw new AccountRequestDenied();
    keys.push(`${tag}:callback:${digest("callback-once", callbackNonce)}`);
  }
  await requireBudget(configuration, SCRIPT, keys, ["120", "60", "30", "300", "8", "300"], signal);
}

// Customer ingress counts global/network once before Auth; verified subject is a separate scope.
const CUSTOMER_SCRIPT = `
local denied = false
for i = 1, #KEYS do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('EXPIRE', KEYS[i], tonumber(ARGV[i * 2])) end
  if count > tonumber(ARGV[i * 2 - 1]) then denied = true end
end
if denied then return 0 end
return 1`;
const customerDigest = (
  configuration: AccountRuntimeConfiguration,
  purpose: string,
  value: string,
) =>
  createHmac("sha256", configuration.csrfSecret)
    .update(`stratum-account-abuse-v1:${purpose}:${value}`)
    .digest("hex");

export async function requireCustomerNetworkAttempt(
  configuration: AccountRuntimeConfiguration,
  network: string,
  signal: AbortSignal,
): Promise<void> {
  const tag = `{stratum-account-${configuration.abuseNamespace}}`;
  await requireBudget(
    configuration,
    CUSTOMER_SCRIPT,
    [`${tag}:global`, `${tag}:network:${customerDigest(configuration, "network", network)}`],
    ["120", "60", "30", "300"],
    signal,
  );
}

export async function requireCustomerSubjectAttempt(
  configuration: AccountRuntimeConfiguration,
  kind: Extract<AccountAttempt, `customer_${string}`>,
  userId: string,
  signal: AbortSignal,
): Promise<void> {
  const tag = `{stratum-account-${configuration.abuseNamespace}}`;
  await requireBudget(
    configuration,
    CUSTOMER_SCRIPT,
    [`${tag}:subject:${kind}:${customerDigest(configuration, kind, userId)}`],
    ["8", "300"],
    signal,
  );
}

/** Credential network/global accounting occurs before Auth, separately from verified subject accounting. */
export async function requireCredentialNetworkAttempt(
  configuration: AccountRuntimeConfiguration,
  network: string,
  signal: AbortSignal,
): Promise<void> {
  const tag = `{stratum-account-${configuration.abuseNamespace}}:credentials`;
  await requireBudget(
    configuration,
    CUSTOMER_SCRIPT,
    [
      `${tag}:global`,
      `${tag}:network:${customerDigest(configuration, "credential-network", network)}`,
    ],
    ["60", "60", "12", "300"],
    signal,
  );
}

/** Counts only the already verified UUID for this fixed credential operation; no quota refunds. */
export async function requireCredentialSubjectAttempt(
  configuration: AccountRuntimeConfiguration,
  kind: Extract<AccountAttempt, `credential_${string}`>,
  userId: string,
  signal: AbortSignal,
): Promise<void> {
  const tag = `{stratum-account-${configuration.abuseNamespace}}:credentials`;
  await requireBudget(
    configuration,
    CUSTOMER_SCRIPT,
    [`${tag}:subject:${kind}:${customerDigest(configuration, kind, userId)}`],
    ["4", "300"],
    signal,
  );
}

/** Consumes a verified password-action nonce before SQL claim. No rollback/refund or retry.
 * Caller first verifies its signed origin/token/UUID/session binding; nonce alone grants nothing.
 * @throws AccountRequestDenied on replay or unavailable shared storage.
 */
export async function consumeAccountPasswordAction(
  configuration: AccountRuntimeConfiguration,
  nonce: string,
  signal: AbortSignal,
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(nonce)) throw new AccountRequestDenied(401);
  const digest = createHmac("sha256", configuration.csrfSecret)
    .update(`stratum-account-password-once-v1:${nonce}`)
    .digest("hex");
  const key = `{stratum-account-${configuration.abuseNamespace}}:password-action:${digest}`;
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    const response = await fetch(configuration.rateLimitUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: deadline,
      headers: {
        Authorization: `Bearer ${configuration.rateLimitToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["SET", key, "used", "NX", "EX", "600"]),
    });
    if (!response.ok) throw new AccountRequestDenied(503);
    const bytes = await accountBodyBytes(response.body, 2048, 2500, 503, deadline);
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(data).length !== 1 ||
      !("result" in data)
    )
      throw new AccountRequestDenied(503);
    if (data.result === null) throw new AccountRequestDenied(409);
    if (data.result !== "OK") throw new AccountRequestDenied(503);
  } catch (error) {
    if (error instanceof AccountRequestDenied) throw error;
    throw new AccountRequestDenied(503);
  }
}

async function requireBudget(
  configuration: AccountRuntimeConfiguration,
  script: string,
  keys: string[],
  limits: string[],
  signal?: AbortSignal,
): Promise<void> {
  try {
    const response = await fetch(configuration.rateLimitUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(2500), ...(signal ? [signal] : [])]),
      headers: {
        Authorization: `Bearer ${configuration.rateLimitToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["EVAL", script, String(keys.length), ...keys, ...limits]),
    });
    if (!response.ok) throw new AccountRequestDenied(503);
    const bytes = await accountBodyBytes(response.body, 2048, 2500, 503, signal);
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (
      !result ||
      typeof result !== "object" ||
      Array.isArray(result) ||
      Object.keys(result).length !== 1 ||
      !Object.hasOwn(result, "result")
    )
      throw new AccountRequestDenied(503);
    const value = (result as { result: unknown }).result;
    if (value === 0) throw new AccountRequestDenied(429);
    if (value !== 1) throw new AccountRequestDenied(503);
  } catch (error) {
    if (error instanceof AccountRequestDenied) throw error;
    throw new AccountRequestDenied(503);
  }
}
