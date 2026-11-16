import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";

vi.mock("server-only", () => ({}));
import { accountCaptchaBinding, requireAccountCaptcha } from "./account-captcha";
import { AccountRequestDenied } from "./account-request-security";

// Authored, NOT RUN: real HMAC/transport/body/response validation with synthetic fetch and clock.
// No provider calls, hosted-Auth token use, ingress trust, browser widget or native network cancellation evidence.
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
const now = Date.parse("2026-11-07T12:00:00.000Z");
const csrf = `${"c".repeat(43)}.${"m".repeat(43)}`;
const network = "192.0.2.1";
const token = "synthetic-application.token_1";
const actions = ["account_signup", "account_resend", "account_google"] as const;
const fetchMock = vi.fn<typeof fetch>();
function binding(config = configuration, suppliedCsrf = csrf) {
  return createHmac("sha256", config.csrfSecret)
    .update(`stratum-account-captcha-v1:${suppliedCsrf}`)
    .digest("hex");
}
function reply(action: (typeof actions)[number] = "account_signup", age = 0) {
  return {
    success: true,
    hostname: "public.example",
    action,
    cdata: binding(),
    challenge_ts: new Date(now - age).toISOString(),
  };
}
function invoke(suppliedToken = token) {
  return requireAccountCaptcha(configuration, suppliedToken, "account_signup", csrf, network);
}
async function denied(work: Promise<void>, status = 503, calls = 1) {
  const failure: unknown = await work.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AccountRequestDenied);
  expect(failure).toMatchObject({
    name: "AccountRequestDenied",
    status,
    message: "This account request could not be accepted.",
  });
  expect(failure).not.toHaveProperty("cause");
  expect(String(failure)).not.toContain("synthetic-private");
  expect(String(failure)).not.toContain(token);
  expect(String(failure)).not.toContain(configuration.turnstileSecret);
  expect(fetchMock).toHaveBeenCalledTimes(calls);
}
function sent(suppliedToken = token, suppliedNetwork = network) {
  expect(fetchMock).toHaveBeenCalledOnce();
  const [destination, options] = fetchMock.mock.calls[0];
  expect(destination).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
  expect(options).toEqual({
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: expect.any(AbortSignal),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: expect.any(URLSearchParams),
  });
  expect(AbortSignal.timeout).toHaveBeenCalledExactlyOnceWith(4000);
  expect([...(options?.body as URLSearchParams).entries()]).toEqual([
    ["secret", configuration.turnstileSecret],
    ["response", suppliedToken],
    ["remoteip", suppliedNetwork],
  ]);
  // The fixed form sends this application's token only; no separate hosted token/SDK call is made here.
}
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(new AbortController().signal);
  vi.spyOn(Date, "now").mockReturnValue(now);
  fetchMock.mockResolvedValue(new Response(JSON.stringify(reply())));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("application CAPTCHA binding and transport (authored, NOT RUN)", () => {
  it("derives an opaque deterministic binding under the fixed CSRF HMAC domain without fetch", () => {
    expect(accountCaptchaBinding(configuration, csrf)).toBe(binding());
    expect(accountCaptchaBinding(configuration, csrf)).toMatch(/^[a-f0-9]{64}$/);
    expect(accountCaptchaBinding(configuration, csrf)).not.toContain(csrf);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(["csrf", "secret", "origin", "namespace"] as const)(
    "uses only CSRF and secret, not incidental %s configuration",
    (changed) => {
      const config = { ...configuration };
      const otherCsrf = changed === "csrf" ? `${"d".repeat(43)}.${"n".repeat(43)}` : csrf;
      if (changed === "secret") config.csrfSecret = "t".repeat(64);
      if (changed === "origin") config.appOrigin = "https://other.example";
      if (changed === "namespace") config.abuseNamespace = "public-other-synthetic";
      const actual = accountCaptchaBinding(config, otherCsrf);
      expect(actual).toBe(binding(config, otherCsrf));
      if (changed === "csrf" || changed === "secret") expect(actual).not.toBe(binding());
      else expect(actual).toBe(binding());
      expect(fetchMock).not.toHaveBeenCalled();
      // Key separation alone does not establish safe rotation or preservation of outstanding challenges.
    },
  );
  it.each(actions)(
    "accepts a matching %s reply through one fixed Siteverify POST",
    async (action) => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(reply(action))));
      await expect(
        requireAccountCaptcha(configuration, token, action, csrf, network),
      ).resolves.toBeUndefined();
      sent();
    },
  );
  it.each(["a", "abc_DEF-123.xyz", "t".repeat(2048)])(
    "accepts a contract token %j unchanged",
    async (suppliedToken) => {
      await expect(invoke(suppliedToken)).resolves.toBeUndefined();
      sent(suppliedToken);
    },
  );
  it.each(["", "t".repeat(2049), "a+b", "a/b", "a=b", "a b", "a\nb", "é", "a?b"])(
    "rejects malformed token %j before transport",
    async (suppliedToken) => {
      await denied(invoke(suppliedToken), 400, 0);
    },
  );
  it("URL-encodes the supplied normalized network value without changing consumer fields", async () => {
    const ipv6 = "2001:db8::1";
    await expect(
      requireAccountCaptcha(configuration, token, "account_signup", csrf, ipv6),
    ).resolves.toBeUndefined();
    sent(token, ipv6);
    expect(String(fetchMock.mock.calls[0][1]?.body)).toContain("remoteip=2001%3Adb8%3A%3A1");
    // Synthetic reserved address; normalization and trusted ingress happen outside this helper.
  });
  it.each(["success", "hostname", "action", "cdata", "challenge_ts"] as const)(
    "preserves a 400 denial for invalid %s response authority",
    async (field) => {
      const result: Record<string, unknown> = reply();
      result[field] = field === "success" ? false : "synthetic-private-mismatch";
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(result)));
      await denied(invoke(), 400);
    },
  );
  it.each([-1, 300000, 300001])(
    "rejects future/expired reply age %i ms without another provider request",
    async (age) => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(reply("account_signup", age))));
      await denied(invoke(), 400);
    },
  );
  it("allows additional provider metadata with otherwise exact authority fields", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...reply(),
          "error-codes": [],
          metadata: { ephemeral_id: "synthetic-id" },
        }),
      ),
    );
    await expect(invoke()).resolves.toBeUndefined();
    sent();
  });
  it.each(["{}", "null", "[]", "1", '"synthetic-private-response"'])(
    "rejects valid JSON without matching provider authority: %s",
    async (body) => {
      fetchMock.mockResolvedValueOnce(new Response(body));
      await denied(invoke(), 400);
    },
  );
  it.each(["{", "", '{"success":true} trailing'])(
    "sanitizes JSON parse failure %j to unavailability",
    async (body) => {
      fetchMock.mockResolvedValueOnce(new Response(body));
      await denied(invoke());
    },
  );
  it.each([302, 400, 429, 500])(
    "does not accept HTTP %i even with matching response fields",
    async (status) => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(reply()), { status }));
      await denied(invoke());
    },
  );
  it.each(["throw", "reject"] as const)("sanitizes transport %s without retry", async (failure) => {
    if (failure === "throw")
      fetchMock.mockImplementationOnce(() => {
        throw new Error("synthetic-private-fetch-detail");
      });
    else fetchMock.mockRejectedValueOnce(new Error("synthetic-private-fetch-detail"));
    await denied(invoke());
  });
  it.each(["exact", "oversize", "invalid-utf8", "missing-body"] as const)(
    "enforces the real 4096-byte/fatal UTF-8 boundary for %s input",
    async (body) => {
      const json = JSON.stringify(reply());
      const bytes =
        body === "invalid-utf8"
          ? new Uint8Array([0xc3, 0x28])
          : body === "missing-body"
            ? null
            : json +
              " ".repeat(
                (body === "exact" ? 4096 : 4097) - new TextEncoder().encode(json).byteLength,
              );
      fetchMock.mockResolvedValueOnce(new Response(bytes));
      if (body === "exact") {
        await expect(invoke()).resolves.toBeUndefined();
        sent();
      } else await denied(invoke());
    },
  );
  it.each(["locked", "read-reject", "read-throw"] as const)(
    "sanitizes %s reader failure with independent cleanup attempts",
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
      await denied(invoke());
      if (failure === "locked") expect(reader.read).not.toHaveBeenCalled();
      else {
        expect(reader.cancel).toHaveBeenCalledOnce();
        expect(reader.releaseLock).toHaveBeenCalledOnce();
      }
    },
  );
  it("ends a stalled body wait at 4000 ms without awaiting nonsettling cleanup or retry", async () => {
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
    const failure = denied(invoke());
    await reading;
    await vi.advanceTimersByTimeAsync(4000);
    await failure;
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
    // Modeled local body deadline only; AbortSignal.timeout is stubbed, not native network cancellation.
  });
  it.each(["fetch", "body"] as const)(
    "rechecks challenge freshness after a pending %s wait",
    async (wait) => {
      let entered!: () => void;
      const pending = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let settle!: (response: Response) => void;
      let finish!: (result: ReadableStreamReadResult<Uint8Array>) => void;
      const reader = {
        read: vi
          .fn<() => Promise<ReadableStreamReadResult<Uint8Array>>>()
          .mockImplementationOnce(() => {
            entered();
            return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => {
              finish = resolve;
            });
          })
          .mockResolvedValue({ done: true, value: undefined }),
        cancel: vi.fn(async () => undefined),
        releaseLock: vi.fn(),
      };
      if (wait === "fetch")
        fetchMock.mockImplementationOnce(() => {
          entered();
          return new Promise<Response>((resolve) => {
            settle = resolve;
          });
        });
      else
        fetchMock.mockResolvedValueOnce({
          ok: true,
          body: { getReader: () => reader },
        } as unknown as Response);
      const failure = denied(invoke(), 400);
      await pending;
      vi.mocked(Date.now).mockReturnValue(now + 300000);
      const json = JSON.stringify(reply());
      if (wait === "fetch") settle(new Response(json));
      else finish({ done: false, value: new TextEncoder().encode(json) });
      await failure;
      if (wait === "body") {
        expect(reader.cancel).toHaveBeenCalledOnce();
        expect(reader.releaseLock).toHaveBeenCalledOnce();
      }
      // Clock jumps, not elapsed network time or a provider token-retention/replay model.
    },
  );
});
