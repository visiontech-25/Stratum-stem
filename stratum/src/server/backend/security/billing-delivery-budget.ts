import "server-only";
import { z } from "zod";
import type { BillingDeliveryConfiguration } from "./billing-delivery-configuration";
import { boundedResponseBytes, CustomerDenied } from "./http";

/** Reserves one shared billing-email invocation allocation before a receipt or reminder claim.
 * @param config Existing reviewed distributed sender budget; no additional store, credential or provider.
 * @param request Same bounded invocation; abort or uncertain budget evidence fails closed.
 * @returns Nothing after an acknowledged allowance; throws CustomerDenied on denial or unavailable evidence.
 * @remarks Historic receipt keys are intentionally retained so reminders cannot bypass receipt minute/day caps.
 * An allowance is consumed even when native selection skips; it is not proof that an email was sent. The reviewed
 * daily allocation must fit Brevo Free after existing Auth and other application usage; these counters do not measure that usage.
 * No retry, recipient, provider API call or native mutation occurs here.
 */
export async function requireBillingDeliveryBudget(
  config: BillingDeliveryConfiguration,
  request: Request,
): Promise<void> {
  if (request.signal.aborted) throw new CustomerDenied(503);
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  const response = await fetch(config.budgetUrl, {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { Authorization: `Bearer ${config.budgetToken}`, "Content-Type": "application/json" },
    body: JSON.stringify([
      "EVAL",
      "local m=redis.call('INCR',KEYS[1]); if m==1 then redis.call('EXPIRE',KEYS[1],60) end local d=redis.call('INCR',KEYS[2]); if d==1 then redis.call('EXPIRE',KEYS[2],86400) end if m>20 or d>tonumber(ARGV[1]) then return 0 end return 1",
      "2",
      "{stratum-billing-receipt}:minute",
      "{stratum-billing-receipt}:day",
      String(config.dailyLimit),
    ]),
  });
  if (response.status !== 200) throw new CustomerDenied(503);
  const budget = z
    .strictObject({ result: z.union([z.literal(0), z.literal(1)]) })
    .parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await boundedResponseBytes(response, 2048, 2500, signal),
        ),
      ),
    );
  if (budget.result !== 1) throw new CustomerDenied(429);
  if (request.signal.aborted) throw new CustomerDenied(503);
}
