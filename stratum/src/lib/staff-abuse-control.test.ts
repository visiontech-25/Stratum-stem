import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RequestDenied } from "./request-security";
import { requireStaffAttempt } from "./staff-abuse-control";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

vi.mock("server-only", () => ({}));
const transport = vi.hoisted(() =>
  vi.fn<typeof import("./staff-redis-command").staffRedisCommand>(),
);
vi.mock("./staff-redis-command", () => ({ staffRedisCommand: transport }));

// Authored, NOT RUN. Real command construction; synthetic transport only.
// No Redis counters, expiry, capacity, isolation or network evidence.
const configuration = { csrfSecret: "synthetic-quota-secret-only" } as StaffRuntimeConfiguration;
const script = `
local global = redis.call('INCR', KEYS[1])
if global == 1 then redis.call('EXPIRE', KEYS[1], 60) end
local subject = redis.call('INCR', KEYS[2])
if subject == 1 then redis.call('EXPIRE', KEYS[2], ARGV[2]) end
if global > 120 or subject > tonumber(ARGV[1]) then return 0 end
return 1`;

beforeEach(() => {
  vi.resetAllMocks();
  transport.mockResolvedValue(1);
});
describe("preserved shared staff attempt policy (synthetic transport)", () => {
  it.each(["password", "google", "callback", "mfa", "session"] as const)(
    "preserves exact %s script, keys and arguments",
    async (kind) => {
      const subject = "synthetic-sensitive-subject";
      const digest = createHmac("sha256", configuration.csrfSecret)
        .update(`staff-abuse-v1:${kind}:${subject}`)
        .digest("hex");
      await expect(requireStaffAttempt(configuration, kind, subject)).resolves.toBeUndefined();
      expect(transport).toHaveBeenCalledExactlyOnceWith(configuration, [
        "EVAL",
        script,
        2,
        "{stratum-staff-v1}:global",
        `{stratum-staff-v1}:${kind}:${digest}`,
        kind === "session" ? 32 : 8,
        kind === "session" ? 60 : 300,
      ]);
      expect(JSON.stringify(transport.mock.calls[0][1])).not.toContain(subject);
      expect(JSON.stringify(transport.mock.calls[0][1])).not.toContain(configuration.csrfSecret);
    },
  );
  it("denies numeric zero with 429 without retry or fallback", async () => {
    transport.mockResolvedValueOnce(0);
    await expect(
      requireStaffAttempt(configuration, "callback", "synthetic-flow"),
    ).rejects.toMatchObject({
      status: 429,
      name: "RequestDenied",
      message: "This request could not be accepted.",
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("retains transport unavailability as 503 without another attempt", async () => {
    transport.mockRejectedValueOnce(new RequestDenied(503));
    await expect(
      requireStaffAttempt(configuration, "password", "synthetic-email"),
    ).rejects.toMatchObject({ status: 503 });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
