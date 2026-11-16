import { createHmac } from "node:crypto";
import type { CredentialConfiguration } from "./credential-configuration.js";
import { credentialBytes, CredentialDenied } from "./credential-http.js";
import { requireCredentialIdentity, type CredentialIdentity } from "./credential-identity.js";

const script = `local allowed = 1
for i = 1, #KEYS do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('EXPIRE', KEYS[i], ARGV[1]) end
  if count > tonumber(ARGV[i + 1]) then allowed = 0 end
end
return allowed`;
async function redis(
  configuration: CredentialConfiguration,
  request: Request,
  command: string[],
): Promise<unknown> {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(2500)]);
  try {
    const response = await fetch(configuration.redisUrl, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Authorization: `Bearer ${configuration.redisToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    if (!response.ok) throw new CredentialDenied();
    const data: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await credentialBytes(response.body, 2048, 1500, signal),
      ),
    );
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(data).length !== 1 ||
      !("result" in data)
    )
      throw new CredentialDenied();
    return data.result;
  } catch (error) {
    if (error instanceof CredentialDenied) throw error;
    throw new CredentialDenied();
  }
}
/** Credential-only global/network accounting before Auth, then verified subject accounting.
 * All scopes count, including denied attempts. No refunds or raw addresses in keys.
 */
export async function credentialBudget(
  configuration: CredentialConfiguration,
  request: Request,
  scope:
    | { network: string; phase: "claim" | "receipt" }
    | { subject: string; phase: "claim" | "receipt" },
): Promise<void> {
  const hash = (value: string) =>
    createHmac("sha256", configuration.budgetSecret)
      .update(`credential-budget-v1\n${value}`)
      .digest("hex");
  const prefix = `{credential-${configuration.budgetNamespace}}:${scope.phase}`;
  const keys =
    "network" in scope
      ? [`${prefix}:global`, `${prefix}:network:${hash(scope.network)}`]
      : [`${prefix}:subject:${hash(scope.subject)}`];
  const result = await redis(configuration, request, [
    "EVAL",
    script,
    String(keys.length),
    ...keys,
    "300",
    ...("network" in scope ? ["300", "60"] : ["12"]),
  ]);
  if (result === 0) throw new CredentialDenied(429);
  if (result !== 1) throw new CredentialDenied();
}
/** Claim-only exact-session fence check. Receipt capability intentionally survives this denial. */
export async function requireUnfencedCredential(
  configuration: CredentialConfiguration,
  request: Request,
  identity: CredentialIdentity,
): Promise<void> {
  requireCredentialIdentity(request, identity);
  const digest = createHmac("sha256", configuration.fenceSecret)
    .update(`stratum-account-revocation-v1:${identity.userId}:${identity.sessionId}`)
    .digest("hex");
  const result = await redis(configuration, request, [
    "GET",
    `{stratum-account-${configuration.fenceNamespace}}:revoked:${digest}`,
  ]);
  requireCredentialIdentity(request, identity);
  if (result === "revoked") throw new CredentialDenied(401);
  if (result !== null) throw new CredentialDenied();
}
