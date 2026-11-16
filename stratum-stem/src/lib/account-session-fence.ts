import "server-only";

import { createHmac } from "node:crypto";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import type { VerifiedAccountIdentity } from "./account-identity-validation";
import { AccountRequestDenied, accountBodyBytes } from "./account-request-security";

function sessionFenceKey(
  configuration: AccountRuntimeConfiguration,
  identity: VerifiedAccountIdentity,
): string {
  const digest = createHmac("sha256", configuration.csrfSecret)
    .update(`stratum-account-revocation-v1:${identity.userId}:${identity.authSessionId}`)
    .digest("hex");
  return `{stratum-account-${configuration.abuseNamespace}}:revoked:${digest}`;
}

async function fenceCommand(
  configuration: AccountRuntimeConfiguration,
  command: string[],
  signal?: AbortSignal,
): Promise<unknown> {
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
      body: JSON.stringify(command),
    });
    if (!response.ok) throw new AccountRequestDenied(503);
    const bytes = await accountBodyBytes(response.body, 2048, 2500, 503, signal);
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== 1 ||
      !Object.hasOwn(value, "result")
    )
      throw new AccountRequestDenied(503);
    return (value as { result: unknown }).result;
  } catch {
    throw new AccountRequestDenied(503);
  }
}

/** No TTL: never guess an Auth session's original lifetime from JWT iat/exp.
 * Activation requires durable, non-evicting shared storage. Rotation/cleanup must preserve existing fences. */
export async function fenceAccountSession(
  configuration: AccountRuntimeConfiguration,
  identity: VerifiedAccountIdentity,
  signal?: AbortSignal,
): Promise<void> {
  const value = await fenceCommand(
    configuration,
    ["SET", sessionFenceKey(configuration, identity), "revoked"],
    signal,
  );
  if (value !== "OK") throw new AccountRequestDenied(503);
}

/** Every owned public BFF operation must call this after same-token signed/live validation.
 * This does not claim to invalidate an access JWT at Auth or authorize direct customer database access. */
export async function requireUnfencedAccountSession(
  configuration: AccountRuntimeConfiguration,
  identity: VerifiedAccountIdentity,
  signal?: AbortSignal,
): Promise<void> {
  const value = await fenceCommand(
    configuration,
    ["GET", sessionFenceKey(configuration, identity)],
    signal,
  );
  if (value === "revoked") throw new AccountRequestDenied(401);
  if (value !== null) throw new AccountRequestDenied(503);
}
