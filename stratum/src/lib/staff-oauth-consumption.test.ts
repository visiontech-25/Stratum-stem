import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestDenied } from "./request-security";
import { newStaffOAuthBinding, STAFF_OAUTH_LIFETIME_SECONDS } from "./staff-oauth-binding";
import { consumeStaffOAuthFlow } from "./staff-oauth-consumption";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

vi.mock("server-only", () => ({}));
const transport = vi.hoisted(() =>
  vi.fn<typeof import("./staff-redis-command").staffRedisCommand>(),
);
vi.mock("./staff-redis-command", () => ({ staffRedisCommand: transport }));

// Real signed binding/HMAC/command construction, mocked time
// and transport. The Set below is a synthetic claim model, NOT a Redis test.
// No actual atomicity, retention, failover, durability, load or cost evidence.
const now = Date.UTC(2026, 10, 7, 9);
const configuration = {
  appOrigin: "https://staff.example.invalid",
  supabaseUrl: "https://auth.example.invalid",
  csrfSecret: "synthetic-consumption-secret-only",
} as StaffRuntimeConfiguration;
const flowId = "synthetic-flow-01";
const pkceDigest = "d".repeat(43);
const script = `
local claimed = redis.call('SET', KEYS[1], 'consumed', 'NX', 'EX', ARGV[1])
if claimed then return 1 end
return 0`;
let binding: string;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
function key(config: StaffRuntimeConfiguration, flow: string) {
  return `{stratum-staff-v1}:oauth-consumed:${createHmac("sha256", config.csrfSecret)
    .update(
      `stratum-oauth-consumption-v1:${JSON.stringify([config.appOrigin, config.supabaseUrl, flow])}`,
    )
    .digest("hex")}`;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(now);
  binding = newStaffOAuthBinding(flowId, pkceDigest, configuration, configuration.csrfSecret, now);
  transport.mockResolvedValue(1);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("consume-once signed browser flow (synthetic shared store)", () => {
  it("sends exactly one fixed NX/EX command with an opaque namespaced key and shared lifetime", async () => {
    await expect(consumeStaffOAuthFlow(configuration, binding, flowId)).resolves.toBeUndefined();
    expect(STAFF_OAUTH_LIFETIME_SECONDS).toBe(600);
    expect(transport).toHaveBeenCalledExactlyOnceWith(configuration, [
      "EVAL",
      script,
      1,
      key(configuration, flowId),
      600,
    ]);
    const command = JSON.stringify(transport.mock.calls[0][1]);
    for (const sensitive of [
      flowId,
      binding,
      configuration.csrfSecret,
      configuration.appOrigin,
      configuration.supabaseUrl,
    ])
      expect(command).not.toContain(sensitive);
    expect(transport.mock.calls[0][1][3]).toMatch(
      /^\{stratum-staff-v1\}:oauth-consumed:[a-f0-9]{64}$/,
    );
  });
  it("uses the same flow key across distinct valid issuance timestamps", async () => {
    const earlier = newStaffOAuthBinding(
      flowId,
      pkceDigest,
      configuration,
      configuration.csrfSecret,
      now - 1000,
    );
    expect(earlier).not.toBe(binding);
    await consumeStaffOAuthFlow(configuration, earlier, flowId);
    await consumeStaffOAuthFlow(configuration, binding, flowId);
    expect(transport.mock.calls.map((call) => call[1][3])).toEqual([
      key(configuration, flowId),
      key(configuration, flowId),
    ]);
    // The helper accepts no Auth code: neither code nor timestamp can select a new key.
  });
  it.each(["app origin", "Auth origin", "flow", "secret"] as const)(
    "separates %s from another authority/flow",
    async (kind) => {
      const other = {
        ...configuration,
        ...(kind === "app origin" ? { appOrigin: "https://other-staff.example.invalid" } : {}),
        ...(kind === "Auth origin" ? { supabaseUrl: "https://other-auth.example.invalid" } : {}),
        ...(kind === "secret" ? { csrfSecret: "synthetic-other-secret-only" } : {}),
      };
      const otherFlow = kind === "flow" ? "synthetic-flow-02" : flowId;
      await consumeStaffOAuthFlow(configuration, binding, flowId);
      await consumeStaffOAuthFlow(
        other,
        newStaffOAuthBinding(otherFlow, pkceDigest, other, other.csrfSecret, now),
        otherFlow,
      );
      expect(transport.mock.calls[1][1][3]).toBe(key(other, otherFlow));
      expect(transport.mock.calls[1][1][3]).not.toBe(transport.mock.calls[0][1][3]);
    },
  );
  it.each([
    "missing",
    "tampered",
    "wrong flow",
    "wrong secret",
    "future",
    "expired",
    "invalid flow",
  ] as const)("denies %s binding before transport", async (kind) => {
    const candidate =
      kind === "missing"
        ? undefined
        : kind === "tampered"
          ? binding + "x"
          : kind === "wrong secret"
            ? newStaffOAuthBinding(flowId, pkceDigest, configuration, "synthetic-wrong-secret", now)
            : kind === "future"
              ? newStaffOAuthBinding(
                  flowId,
                  pkceDigest,
                  configuration,
                  configuration.csrfSecret,
                  now + 1000,
                )
              : kind === "expired"
                ? newStaffOAuthBinding(
                    flowId,
                    pkceDigest,
                    configuration,
                    configuration.csrfSecret,
                    now - 600_000,
                  )
                : binding;
    await expect(
      consumeStaffOAuthFlow(
        configuration,
        candidate,
        kind === "wrong flow" ? "synthetic-other-flow" : kind === "invalid flow" ? "bad" : flowId,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(transport).not.toHaveBeenCalled();
  });
  it("denies duplicate acknowledgement with 409 and never releases/retries", async () => {
    transport.mockResolvedValueOnce(0);
    await expect(consumeStaffOAuthFlow(configuration, binding, flowId)).rejects.toMatchObject({
      status: 409,
    });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1]).toEqual([
      "EVAL",
      script,
      1,
      key(configuration, flowId),
      600,
    ]);
  });
  it("denies unavailable transport without repair or retry", async () => {
    transport.mockRejectedValueOnce(new RequestDenied(503));
    await expect(consumeStaffOAuthFlow(configuration, binding, flowId)).rejects.toMatchObject({
      status: 503,
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("accepts acknowledgement just inside the deadline, but burns and denies one at the deadline", async () => {
    const reply = deferred<0 | 1>();
    transport.mockReturnValueOnce(reply.promise);
    const pending = consumeStaffOAuthFlow(configuration, binding, flowId);
    vi.spyOn(Date, "now").mockReturnValue(now + 600_000 - 1);
    reply.resolve(1);
    await expect(pending).resolves.toBeUndefined();

    vi.spyOn(Date, "now").mockReturnValue(now);
    const expiredReply = deferred<0 | 1>();
    transport.mockReturnValueOnce(expiredReply.promise);
    const expired = consumeStaffOAuthFlow(configuration, binding, flowId);
    vi.spyOn(Date, "now").mockReturnValue(now + 600_000);
    expiredReply.resolve(1);
    await expect(expired).rejects.toMatchObject({ status: 403 });
    expect(transport).toHaveBeenCalledTimes(2); // One command per invocation; no release.
    await expect(consumeStaffOAuthFlow(configuration, binding, flowId)).rejects.toMatchObject({
      status: 403,
    });
    expect(transport).toHaveBeenCalledTimes(2); // Expired binding cannot recreate a marker.
  });
  it("models a lost reply retaining a tombstone and denying a later replay", async () => {
    const claimed = new Set<string | number>();
    transport.mockImplementationOnce(async (_config, command) => {
      claimed.add(command[3]);
      throw new RequestDenied(503); // Synthetic server claim followed by lost response.
    });
    await expect(consumeStaffOAuthFlow(configuration, binding, flowId)).rejects.toMatchObject({
      status: 503,
    });
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockImplementation(async (_config, command) => (claimed.has(command[3]) ? 0 : 1));
    await expect(consumeStaffOAuthFlow(configuration, binding, flowId)).rejects.toMatchObject({
      status: 409,
    });
    expect(claimed.size).toBe(1);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(
      transport.mock.calls.every((call) => call[1][0] === "EVAL" && call[1][1] === script),
    ).toBe(true);
  });
  it("defines one winner for concurrent invocations in a synchronous synthetic claim model", async () => {
    const claimed = new Set<string | number>();
    transport.mockImplementation(async (_config, command) => {
      if (claimed.has(command[3])) return 0;
      claimed.add(command[3]);
      return 1;
    });
    const outcomes = await Promise.allSettled([
      consumeStaffOAuthFlow(configuration, binding, flowId),
      consumeStaffOAuthFlow(configuration, binding, flowId),
    ]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const loser = outcomes.find((result) => result.status === "rejected");
    expect(loser).toMatchObject({ status: "rejected", reason: { status: 409 } });
    expect(claimed.size).toBe(1);
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
