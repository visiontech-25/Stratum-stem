import "server-only";

import { createHmac } from "node:crypto";
import { RequestDenied } from "./request-security";
import { staffRedisCommand } from "./staff-redis-command";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

// Atomic, shared counters; no per-process fallback. Limits are authored policy,
// not load/cost evidence. A service failure denies the operation before Auth.
const script = `
local global = redis.call('INCR', KEYS[1])
if global == 1 then redis.call('EXPIRE', KEYS[1], 60) end
local subject = redis.call('INCR', KEYS[2])
if subject == 1 then redis.call('EXPIRE', KEYS[2], ARGV[2]) end
if global > 120 or subject > tonumber(ARGV[1]) then return 0 end
return 1`;

export async function requireStaffAttempt(
  configuration: StaffRuntimeConfiguration,
  kind: "password" | "google" | "callback" | "mfa" | "session",
  subject: string,
): Promise<void> {
  const digest = createHmac("sha256", configuration.csrfSecret)
    .update(`staff-abuse-v1:${kind}:${subject}`)
    .digest("hex");
  const result = await staffRedisCommand(configuration, [
    "EVAL",
    script,
    2,
    "{stratum-staff-v1}:global",
    `{stratum-staff-v1}:${kind}:${digest}`,
    kind === "session" ? 32 : 8,
    kind === "session" ? 60 : 300,
  ]);
  if (result === 0) throw new RequestDenied(429);
}
