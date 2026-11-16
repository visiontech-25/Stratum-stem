import "server-only";

import { createHmac } from "node:crypto";
import { RequestDenied } from "./request-security";
import { requireStaffOAuthBinding, STAFF_OAUTH_LIFETIME_SECONDS } from "./staff-oauth-binding";
import { staffRedisCommand } from "./staff-redis-command";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const script = `
local claimed = redis.call('SET', KEYS[1], 'consumed', 'NX', 'EX', ARGV[1])
if claimed then return 1 end
return 0`;

/** Burns a signed browser flow once, not an identity or an admission grant.
 * Never release/retry a claim, including after uncertain transport or exchange failure.
 */
export async function consumeStaffOAuthFlow(
  configuration: StaffRuntimeConfiguration,
  binding: string | undefined,
  flowId: string,
): Promise<void> {
  requireStaffOAuthBinding(binding, flowId, configuration, configuration.csrfSecret);
  const digest = createHmac("sha256", configuration.csrfSecret)
    .update(
      `stratum-oauth-consumption-v1:${JSON.stringify([configuration.appOrigin, configuration.supabaseUrl, flowId])}`,
    )
    .digest("hex");
  const result = await staffRedisCommand(configuration, [
    "EVAL",
    script,
    1,
    `{stratum-staff-v1}:oauth-consumed:${digest}`,
    STAFF_OAUTH_LIFETIME_SECONDS,
  ]);
  if (result === 0) throw new RequestDenied(409);
  // An acknowledgement after expiry still burns the claim, but cannot exchange.
  requireStaffOAuthBinding(binding, flowId, configuration, configuration.csrfSecret);
}
