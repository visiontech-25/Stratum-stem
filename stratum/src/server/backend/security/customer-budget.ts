import { createHmac } from "node:crypto";
import type { CustomerConfiguration } from "./customer-configuration.js";
import { boundedResponseBytes, CustomerDenied } from "./http.js";

// Every scope is counted even when another exceeds budget. No refunds or raw contacts/IPs.
const script = `local allowed = 1
for i = 1, #KEYS do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('EXPIRE', KEYS[i], ARGV[1]) end
  if count > tonumber(ARGV[i + 1]) then allowed = 0 end
end
return allowed`;
export async function customerBudget(
  configuration: CustomerConfiguration,
  request: Request,
  scope: { network: string } | { subject: string },
): Promise<void> {
  const hash = (value: string) =>
    createHmac("sha256", configuration.budgetSecret)
      .update(`customer-budget-v1\n${value}`)
      .digest("hex");
  const prefix = `{customer-${configuration.budgetNamespace}}`;
  // Preliminary global/network accounting happens once, before Auth. Subject accounting is separate.
  const keys =
    "network" in scope
      ? [`${prefix}:global`, `${prefix}:network:${hash(scope.network)}`]
      : [`${prefix}:subject:${hash(scope.subject)}`];
  const limits = "network" in scope ? ["600", "180"] : ["30"];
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
      body: JSON.stringify(["EVAL", script, String(keys.length), ...keys, "300", ...limits]),
    });
    if (!response.ok) throw new CustomerDenied();
    const data: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await boundedResponseBytes(response, 2048, 1500, signal),
      ),
    );
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(data).length !== 1 ||
      !("result" in data)
    )
      throw new CustomerDenied();
    if (data.result === 0) throw new CustomerDenied(429);
    if (data.result !== 1) throw new CustomerDenied();
  } catch (error) {
    if (error instanceof CustomerDenied) throw error;
    throw new CustomerDenied();
  }
}
