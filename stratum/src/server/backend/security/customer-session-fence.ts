import { createHmac } from "node:crypto";
import type { CustomerConfiguration } from "./customer-configuration.js";
import { requireCustomerIdentity, type CustomerIdentity } from "./customer-identity.js";
import { boundedResponseBytes, CustomerDenied } from "./http.js";

/** Exact public-session fence protocol. No TTL, refresh-token lifetime guesses or fallback. */
export async function requireUnfencedCustomer(
  configuration: CustomerConfiguration,
  request: Request,
  identity: CustomerIdentity,
): Promise<void> {
  requireCustomerIdentity(request, identity);
  const digest = createHmac("sha256", configuration.fenceSecret)
    .update(`stratum-account-revocation-v1:${identity.userId}:${identity.sessionId}`)
    .digest("hex");
  const key = `{stratum-account-${configuration.fenceNamespace}}:revoked:${digest}`;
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
      body: JSON.stringify(["GET", key]),
    });
    if (!response.ok) throw new CustomerDenied();
    const data: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await boundedResponseBytes(response, 2048, 1500, signal),
      ),
    );
    requireCustomerIdentity(request, identity);
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(data).length !== 1 ||
      !("result" in data)
    )
      throw new CustomerDenied();
    if (data.result === "revoked") throw new CustomerDenied(401);
    if (data.result !== null) throw new CustomerDenied();
  } catch (error) {
    if (error instanceof CustomerDenied) throw error;
    throw new CustomerDenied();
  }
}
