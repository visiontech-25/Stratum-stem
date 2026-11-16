import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";

vi.mock("server-only", () => ({}));
import { requireAccountAttempt, type AccountAttempt } from "./account-abuse-control";
import { AccountRequestDenied } from "./account-request-security";

// Authored, NOT RUN: real key/command/parser/body code, synthetic fetch and store replies.
// No Lua runs here; these definitions do not establish quotas, atomicity, replay retention or ingress trust.
const configuration: AccountRuntimeConfiguration = {
  state: "enabled",
  appOrigin: "https://public.example",
  supabaseUrl: "https://synthetic.supabase.co",
  publishableKey: "synthetic-public-key",
  csrfSecret: "s".repeat(64),
  rateLimitUrl: "https://synthetic.upstash.io/",
  rateLimitToken: "synthetic-store-token",
  abuseNamespace: "public-synthetic",
  networkHeader: "x-real-ip",
  turnstileSecret: "synthetic-challenge-secret",
  turnstileSiteKey: "synthetic-challenge-site-key",
  secureCookies: true,
};
const network = "192.0.2.1";
const subject = "synthetic@example.invalid";
const nonce = "b".repeat(43);
const fetchMock = vi.fn<typeof fetch>();
function digest(purpose: string, value: string, secret = configuration.csrfSecret) {
  return createHmac("sha256", secret)
    .update(`stratum-account-abuse-v1:${purpose}:${value}`)
    .digest("hex");
}
function command() {
  expect(fetchMock).toHaveBeenCalledOnce();
  const [destination, options] = fetchMock.mock.calls[0];
  expect(destination).toBe(configuration.rateLimitUrl);
  expect(options).toEqual({
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: expect.any(AbortSignal),
    headers: {
      Authorization: `Bearer ${configuration.rateLimitToken}`,
      "Content-Type": "application/json",
    },
    body: expect.any(String),
  });
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(2500);
  return JSON.parse(String(options?.body)) as string[];
}
async function expectUnavailable(work: Promise<void>) {
  const failure: unknown = await work.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AccountRequestDenied);
  expect(failure).toMatchObject({
    name: "AccountRequestDenied",
    status: 503,
    message: "This account request could not be accepted.",
  });
  expect(failure).not.toHaveProperty("cause");
  expect(String(failure)).not.toContain("synthetic-private");
  expect(fetchMock).toHaveBeenCalledOnce();
}
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(new AbortController().signal);
  fetchMock.mockResolvedValue(new Response('{"result":1}'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("public quota/replay command boundary (synthetic transport; execution deferred)", () => {
  it.each(["password", "signup", "google", "callback", "logout"] as const)(
    "encodes the fixed %s quotas with opaque same-slot scope keys",
    async (kind: AccountAttempt) => {
      await expect(
        requireAccountAttempt(configuration, kind, network, subject),
      ).resolves.toBeUndefined();
      const sent = command();
      const tag = "{stratum-account-public-synthetic}";
      expect(sent[0]).toBe("EVAL");
      expect(sent[2]).toBe("3");
      expect(sent.slice(3)).toEqual([
        `${tag}:global`,
        `${tag}:network:${digest("network", network)}`,
        `${tag}:subject:${kind}:${digest(kind, subject)}`,
        "120",
        "60",
        "30",
        "300",
        "8",
        "300",
      ]);
      expect(sent.join(" ")).not.toContain(network);
      expect(sent.join(" ")).not.toContain(subject);
      // Static command policy, not execution of INCR/EXPIRE or the claim's conditional placement.
      const script = sent[1];
      expect(script).toContain("for i = 1, 3 do");
      expect(script).toContain("redis.call('INCR', KEYS[i])");
      expect(script).toContain("redis.call('EXPIRE', KEYS[i], tonumber(ARGV[i * 2]))");
      expect(script).toContain("if denied then return 0 end");
      expect(script.indexOf("if denied then return 0 end")).toBeLessThan(
        script.indexOf("redis.call('SET'"),
      );
      expect(script).toContain("redis.call('SET', KEYS[4], 'used', 'NX', 'EX', 600)");
    },
  );
  it("adds only the existing HMAC nonce key as the fourth callback scope", async () => {
    await requireAccountAttempt(configuration, "callback", network, nonce, nonce);
    const sent = command();
    expect(sent[2]).toBe("4");
    expect(sent[6]).toBe(
      `{stratum-account-public-synthetic}:callback:${digest("callback-once", nonce)}`,
    );
    expect(sent.slice(7)).toEqual(["120", "60", "30", "300", "8", "300"]);
    expect(sent.join(" ")).not.toContain(nonce);
  });
  it("does not let a different subject or network select a new original-nonce replay key", async () => {
    fetchMock.mockImplementation(async () => new Response('{"result":1}'));
    await requireAccountAttempt(configuration, "callback", network, nonce, nonce);
    await requireAccountAttempt(
      configuration,
      "callback",
      "192.0.2.2",
      "synthetic-other-subject",
      nonce,
    );
    const commands = fetchMock.mock.calls.map(
      ([, options]) => JSON.parse(String(options?.body)) as string[],
    );
    expect(commands[0][4]).not.toBe(commands[1][4]);
    expect(commands[0][5]).not.toBe(commands[1][5]);
    expect(commands[0][6]).toBe(commands[1][6]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it.each(["namespace", "secret", "nonce"] as const)(
    "separates callback replay keys when %s changes without claiming rotation safety",
    async (changed) => {
      const config = { ...configuration };
      const otherNonce = changed === "nonce" ? "c".repeat(43) : nonce;
      if (changed === "namespace") config.abuseNamespace = "public-other-synthetic";
      if (changed === "secret") config.csrfSecret = "t".repeat(64);
      fetchMock.mockImplementation(async () => new Response('{"result":1}'));
      await requireAccountAttempt(configuration, "callback", network, nonce, nonce);
      await requireAccountAttempt(config, "callback", network, otherNonce, otherNonce);
      const commands = fetchMock.mock.calls.map(
        ([, options]) => JSON.parse(String(options?.body)) as string[],
      );
      expect(commands[1][6]).toBe(
        `{stratum-account-${config.abuseNamespace}}:callback:${digest("callback-once", otherNonce, config.csrfSecret)}`,
      );
      expect(commands[1][6]).not.toBe(commands[0][6]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // Different keys do not establish preservation of already-consumed nonces through configuration rotation.
    },
  );
  it.each(["", "b".repeat(42), "b".repeat(44), "!".repeat(43), "b".repeat(42) + "\n"])(
    "rejects malformed callback nonce %j before transport",
    async (invalid) => {
      await expect(
        requireAccountAttempt(configuration, "callback", network, subject, invalid),
      ).rejects.toMatchObject({ name: "AccountRequestDenied", status: 403 });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it.each(["password", "signup", "google", "logout"] as const)(
    "rejects a nonce on the %s operation before transport",
    async (kind) => {
      await expect(
        requireAccountAttempt(configuration, kind, network, subject, nonce),
      ).rejects.toMatchObject({ status: 403 });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it("projects only an exact numeric zero to quota/replay denial without retry", async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"result":0}'));
    await expect(
      requireAccountAttempt(configuration, "callback", network, nonce, nonce),
    ).rejects.toMatchObject({
      name: "AccountRequestDenied",
      status: 429,
      message: "This account request could not be accepted.",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it.each([
    '{"result":"1"}',
    '{"result":"0"}',
    '{"result":true}',
    '{"result":null}',
    '{"result":2}',
    '{"result":-1}',
    '{"result":1,"extra":"synthetic-private-detail"}',
    '{"error":"synthetic-private-detail"}',
    "[1]",
    "null",
    "1",
    "{",
  ])("fails closed on a noncontract reply %s without retry", async (body) => {
    fetchMock.mockResolvedValueOnce(new Response(body));
    await expectUnavailable(requireAccountAttempt(configuration, "password", network, subject));
  });
  it.each([302, 429, 500])("does not treat HTTP %s as the Lua result", async (status) => {
    fetchMock.mockResolvedValueOnce(new Response('{"result":0}', { status }));
    await expect(
      requireAccountAttempt(configuration, "password", network, subject),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it.each(["throw", "reject"] as const)(
    "sanitizes a transport %s without local fallback or retry",
    async (failure) => {
      if (failure === "throw")
        fetchMock.mockImplementationOnce(() => {
          throw new Error("synthetic-private-fetch-detail");
        });
      else fetchMock.mockRejectedValueOnce(new Error("synthetic-private-fetch-detail"));
      await expectUnavailable(requireAccountAttempt(configuration, "password", network, subject));
    },
  );
  it.each(["exact", "oversize", "invalid-utf8", "missing-body"] as const)(
    "bounds the %s response body using the real body helper",
    async (body) => {
      const bytes =
        body === "invalid-utf8"
          ? new Uint8Array([0xc3, 0x28])
          : body === "missing-body"
            ? null
            : '{"result":1}' + " ".repeat((body === "exact" ? 2048 : 2049) - 12);
      fetchMock.mockResolvedValueOnce(new Response(bytes));
      const work = requireAccountAttempt(configuration, "password", network, subject);
      if (body === "exact") await expect(work).resolves.toBeUndefined();
      else await expect(work).rejects.toMatchObject({ status: 503 });
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );
  it("ends a stalled body wait locally after 2500 ms without awaiting cleanup or retrying", async () => {
    vi.useFakeTimers();
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const reader = {
      read: vi.fn(() => {
        entered();
        return new Promise<ReadableStreamReadResult<Uint8Array>>(() => undefined);
      }),
      cancel: vi.fn(() => new Promise<void>(() => undefined)),
      releaseLock: vi.fn(),
    };
    fetchMock.mockResolvedValueOnce({
      ok: true,
      body: { getReader: () => reader },
    } as unknown as Response);
    const work = requireAccountAttempt(configuration, "callback", network, nonce, nonce);
    const denied = expect(work).rejects.toMatchObject({ status: 503 });
    await reading;
    await vi.advanceTimersByTimeAsync(2500);
    await denied;
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    // This controls only the body deadline; the fetch signal above is synthetic, not native network cancellation.
  });
});
