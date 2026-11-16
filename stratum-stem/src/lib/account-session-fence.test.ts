import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import type { VerifiedAccountIdentity } from "./account-identity-validation";

vi.mock("server-only", () => ({}));
import { fenceAccountSession, requireUnfencedAccountSession } from "./account-session-fence";
import { AccountRequestDenied } from "./account-request-security";

// Authored, NOT RUN: actual key/command/body/parser code with synthetic fetch/store replies.
// These definitions do not verify Redis persistence, non-eviction, failover, Auth revocation or BFF integration.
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
// The helper consumes already-verified identity; this fixture does not perform signed/live validation.
const identity: VerifiedAccountIdentity = {
  userId: "10000000-0000-4000-8000-000000000001",
  authSessionId: "20000000-0000-4000-8000-000000000002",
  assurance: "aal1",
  expiresAt: 1_900_000_000_000,
};
const fetchMock = vi.fn<typeof fetch>();
const operations = ["write", "read"] as const;
type Operation = (typeof operations)[number];
function invoke(operation: Operation, config = configuration, verified = identity) {
  return operation === "write"
    ? fenceAccountSession(config, verified)
    : requireUnfencedAccountSession(config, verified);
}
function key(config = configuration, verified = identity) {
  const digest = createHmac("sha256", config.csrfSecret)
    .update(`stratum-account-revocation-v1:${verified.userId}:${verified.authSessionId}`)
    .digest("hex");
  return `{stratum-account-${config.abuseNamespace}}:revoked:${digest}`;
}
function sent(index = 0) {
  const [destination, options] = fetchMock.mock.calls[index];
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
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("participating public BFF session-fence boundary (synthetic transport; execution deferred)", () => {
  it.each(operations)(
    "encodes one opaque same-slot %s command with no session-lifetime estimate",
    async (operation) => {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ result: operation === "write" ? "OK" : null })),
      );
      await expect(invoke(operation)).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(2500);
      const command = sent();
      expect(command).toEqual(operation === "write" ? ["SET", key(), "revoked"] : ["GET", key()]);
      expect(command.join(" ")).not.toContain(identity.userId);
      expect(command.join(" ")).not.toContain(identity.authSessionId);
      expect(command.join(" ")).not.toContain(String(identity.expiresAt));
      // Exact SET arity excludes EX/PX/EXAT/PXAT/KEEPTTL and conditional-write shortcuts.
    },
  );
  it.each(["user", "session", "namespace", "secret", "expiry", "assurance"] as const)(
    "derives keys from authority inputs, not the %s fixture's incidental metadata",
    async (changed) => {
      const config = { ...configuration };
      const verified = { ...identity };
      if (changed === "user") verified.userId = "30000000-0000-4000-8000-000000000003";
      if (changed === "session") verified.authSessionId = "40000000-0000-4000-8000-000000000004";
      if (changed === "namespace") config.abuseNamespace = "public-other-synthetic";
      if (changed === "secret") config.csrfSecret = "t".repeat(64);
      if (changed === "expiry") verified.expiresAt += 86_400_000;
      if (changed === "assurance") verified.assurance = "aal2";
      fetchMock.mockImplementation(async () => new Response('{"result":"OK"}'));
      await fenceAccountSession(configuration, identity);
      await fenceAccountSession(config, verified);
      const first = sent(0);
      const second = sent(1);
      expect(first).toEqual(["SET", key(), "revoked"]);
      expect(second).toEqual(["SET", key(config, verified), "revoked"]);
      if (changed === "expiry" || changed === "assurance") expect(second[1]).toBe(first[1]);
      else expect(second[1]).not.toBe(first[1]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      // A changed secret/namespace selects another key: it is NOT evidence that rotation preserves prior fences.
    },
  );
  it.each([null, "ok", "revoked", 1, 0, true, {}])(
    "requires exactly OK, not %j, for a write acknowledgement",
    async (result) => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ result })));
      await expectUnavailable(fenceAccountSession(configuration, identity));
    },
  );
  it.each(["OK", "", 1, 0, false, {}, []])(
    "does not treat unexpected read value %j as absence",
    async (result) => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ result })));
      await expectUnavailable(requireUnfencedAccountSession(configuration, identity));
    },
  );
  it("projects an exact revoked read to 401 without deleting, expiring or retrying the fence", async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"result":"revoked"}'));
    await expect(requireUnfencedAccountSession(configuration, identity)).rejects.toMatchObject({
      name: "AccountRequestDenied",
      status: 401,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sent()).toEqual(["GET", key()]);
  });
  it("uses the same write/read key across caller-supplied access-token expiry changes", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('{"result":"OK"}'))
      .mockResolvedValueOnce(new Response('{"result":"revoked"}'));
    await fenceAccountSession(configuration, identity);
    await expect(
      requireUnfencedAccountSession(configuration, {
        ...identity,
        expiresAt: identity.expiresAt + 86_400_000,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(sent(0)).toEqual(["SET", key(), "revoked"]);
    expect(sent(1)).toEqual(["GET", key()]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Predetermined replies, not a store implementation or proof of durable read-after-write behavior.
  });
  describe.each(operations)("%s failure projection", (operation) => {
    it.each([
      "{}",
      '{"error":"synthetic-private-detail"}',
      '{"result":null,"extra":"synthetic-private-detail"}',
      '{"result":"OK","extra":true}',
      '[{"result":null}]',
      "null",
      "1",
      "{",
    ])("rejects noncontract envelope %s", async (body) => {
      fetchMock.mockResolvedValueOnce(new Response(body));
      await expectUnavailable(invoke(operation));
    });
    it.each([302, 429, 500])(
      "rejects HTTP %s even with an otherwise acceptable body",
      async (status) => {
        fetchMock.mockResolvedValueOnce(
          new Response(JSON.stringify({ result: operation === "write" ? "OK" : null }), { status }),
        );
        await expectUnavailable(invoke(operation));
      },
    );
    it.each(["throw", "reject"] as const)(
      "sanitizes transport %s without retry or local fallback",
      async (failure) => {
        if (failure === "throw")
          fetchMock.mockImplementationOnce(() => {
            throw new Error("synthetic-private-fetch-detail");
          });
        else fetchMock.mockRejectedValueOnce(new Error("synthetic-private-fetch-detail"));
        await expectUnavailable(invoke(operation));
      },
    );
    it.each(["exact", "oversize", "invalid-utf8", "missing-body"] as const)(
      "applies the real body bound to %s input",
      async (body) => {
        const json = JSON.stringify({ result: operation === "write" ? "OK" : null });
        const bytes =
          body === "invalid-utf8"
            ? new Uint8Array([0xc3, 0x28])
            : body === "missing-body"
              ? null
              : json +
                " ".repeat(
                  (body === "exact" ? 2048 : 2049) - new TextEncoder().encode(json).byteLength,
                );
        fetchMock.mockResolvedValueOnce(new Response(bytes));
        if (body === "exact") {
          await expect(invoke(operation)).resolves.toBeUndefined();
          expect(fetchMock).toHaveBeenCalledOnce();
        } else await expectUnavailable(invoke(operation));
      },
    );
    it.each(["locked", "read-reject", "read-throw"] as const)(
      "sanitizes %s body-reader failures",
      async (failure) => {
        const reader = {
          read: vi.fn(() => {
            if (failure === "read-throw") throw new Error("synthetic-private-reader-detail");
            return Promise.reject(new Error("synthetic-private-reader-detail"));
          }),
          cancel: vi.fn(async () => undefined),
          releaseLock: vi.fn(),
        };
        fetchMock.mockResolvedValueOnce({
          ok: true,
          body: {
            getReader: () => {
              if (failure === "locked") throw new Error("synthetic-private-lock-detail");
              return reader;
            },
          },
        } as unknown as Response);
        await expectUnavailable(invoke(operation));
        if (failure === "locked") expect(reader.read).not.toHaveBeenCalled();
        else {
          expect(reader.cancel).toHaveBeenCalledOnce();
          expect(reader.releaseLock).toHaveBeenCalledOnce();
        }
      },
    );
    it("bounds a stalled read without awaiting nonsettling cleanup", async () => {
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
      const denied = expectUnavailable(invoke(operation));
      await reading;
      await vi.advanceTimersByTimeAsync(2500);
      await denied;
      expect(reader.cancel).toHaveBeenCalledOnce();
      expect(reader.releaseLock).toHaveBeenCalledOnce();
      // Synthetic fetch signal; no physical network cancellation, persisted fence or provider outcome is established.
    });
  });
});
