import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountContinuationFailed, continueAccountCallback } from "./account-continuation-request";

const csrf = `${"c".repeat(43)}.${"m".repeat(43)}`;
const prepared = { csrf, captchaSiteKey: "s".repeat(24), captchaBinding: "a".repeat(64) };
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, deny) => {
    resolve = accept;
    reject = deny;
  });
  return { promise, resolve, reject };
}
async function expectFailure(work: Promise<unknown>, mutationAttempted: boolean) {
  await expect(work).rejects.toBeInstanceOf(AccountContinuationFailed);
  await expect(work).rejects.toMatchObject({
    mutationAttempted,
    message: new AccountContinuationFailed(mutationAttempted).message,
  });
  await expect(work).rejects.not.toHaveProperty("cause");
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Authored, NOT RUN. Real request/protocol/local Web APIs with synthetic fetch,
// marker and timing; not browser dispatch, provider/cookie state or rollback evidence.
describe("callback request preparation, classification and settlement boundaries", () => {
  it.each([
    { name: "null", body: null, status: 200 },
    { name: "array", body: [prepared], status: 200 },
    {
      name: "missing csrf",
      body: { captchaSiteKey: prepared.captchaSiteKey, captchaBinding: prepared.captchaBinding },
      status: 200,
    },
    { name: "invalid csrf", body: { ...prepared, csrf: "synthetic-invalid" }, status: 200 },
    { name: "invalid site key", body: { ...prepared, captchaSiteKey: "short" }, status: 200 },
    { name: "invalid binding", body: { ...prepared, captchaBinding: "A".repeat(64) }, status: 200 },
    {
      name: "extra callback code",
      body: { ...prepared, code: "synthetic-never-posted" },
      status: 200,
    },
    { name: "wrong status", body: prepared, status: 202 },
  ])("rejects $name preparation without marking or posting", async ({ body, status }) => {
    const fetch = vi.fn().mockResolvedValueOnce(json(body, status));
    vi.stubGlobal("fetch", fetch);
    const mark = vi.fn();
    await expectFailure(continueAccountCallback(new AbortController().signal, mark), false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalled();
  });

  const accepted = [
    {
      name: "verified identity",
      status: 200,
      body: { state: "identity_verified", next: "/account" },
      expected: { state: "identity_verified", next: "/account" },
    },
    ...[400, 401, 403, 405, 409, 413, 415, 429, 503].map((status) => ({
      name: `fixed denial ${status}`,
      status,
      body: {
        error:
          status === 503
            ? "Account access is unavailable."
            : "This account request could not be accepted.",
      },
      expected: { state: "denied" },
    })),
    ...(["provider_acknowledged", "unknown"] as const).map((provider) => ({
      name: `cleanup ${provider}`,
      status: 503,
      body: { error: "Account access could not be completed.", cleanup: provider },
      expected: { state: "cleanup", provider },
    })),
  ];
  it.each(accepted)(
    "preserves exact $name without an internal retry",
    async ({ body, status, expected }) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(json(prepared))
        .mockResolvedValueOnce(json(body, status));
      vi.stubGlobal("fetch", fetch);
      const mark = vi.fn();
      expect(await continueAccountCallback(new AbortController().signal, mark)).toEqual(expected);
      expect(mark).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    {
      name: "verified reply at wrong status",
      status: 202,
      body: { state: "identity_verified", next: "/account" },
    },
    {
      name: "external destination",
      status: 200,
      body: { state: "identity_verified", next: "https://synthetic.invalid" },
    },
    {
      name: "verified reply extra identity",
      status: 200,
      body: { state: "identity_verified", next: "/account", identity: "synthetic-private" },
    },
    {
      name: "unrelated logout success",
      status: 200,
      body: { state: "signed_out", sessionDenied: true, provider: "acknowledged", next: "/login" },
    },
    { name: "empty object", status: 200, body: {} },
    { name: "null", status: 200, body: null },
    { name: "array", status: 200, body: [{ state: "identity_verified", next: "/account" }] },
    {
      name: "contradictory cleanup",
      status: 503,
      body: { error: "Account access could not be completed.", cleanup: "acknowledged" },
    },
    {
      name: "cleanup extra code",
      status: 503,
      body: {
        error: "Account access could not be completed.",
        cleanup: "unknown",
        code: "synthetic-private",
      },
    },
    {
      name: "provider error text",
      status: 403,
      body: { error: "synthetic-private-provider-detail" },
    },
  ])("sanitizes attempted $name as unknown", async ({ body, status }) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(prepared))
      .mockResolvedValueOnce(json(body, status));
    vi.stubGlobal("fetch", fetch);
    const mark = vi.fn();
    await expectFailure(continueAccountCallback(new AbortController().signal, mark), true);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["throws", "aborts"] as const)(
    "keeps a marker that %s conservatively attempted without dispatching a POST",
    async (mode) => {
      const controller = new AbortController();
      const fetch = vi.fn().mockResolvedValueOnce(json(prepared));
      vi.stubGlobal("fetch", fetch);
      const mark = vi.fn(() => {
        if (mode === "throws") throw new Error("synthetic-private-marker");
        controller.abort();
      });
      await expectFailure(continueAccountCallback(controller.signal, mark), true);
      expect(mark).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      // The conservative marker is not proof of actual dispatch or server mutation.
    },
  );

  it.each(["preparation", "post"] as const)(
    "contains a synchronous %s fetch exception without leaking cause or retrying",
    async (stage) => {
      const fetch = vi.fn();
      if (stage === "post") fetch.mockResolvedValueOnce(json(prepared));
      fetch.mockImplementationOnce(() => {
        throw new Error("synthetic-private-network");
      });
      vi.stubGlobal("fetch", fetch);
      const mark = vi.fn();
      await expectFailure(
        continueAccountCallback(new AbortController().signal, mark),
        stage === "post",
      );
      expect(fetch).toHaveBeenCalledTimes(stage === "post" ? 2 : 1);
      expect(mark).toHaveBeenCalledTimes(stage === "post" ? 1 : 0);
    },
  );

  it.each(
    (["caller", "deadline"] as const).flatMap((cancellation) =>
      (["reply", "failure"] as const).map((outcome) => ({ cancellation, outcome })),
    ),
  )(
    "keeps $cancellation preparation denial after late $outcome without posting",
    async ({ cancellation, outcome }) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const pending = deferred<Response>();
      const fetch = vi.fn().mockReturnValueOnce(pending.promise);
      vi.stubGlobal("fetch", fetch);
      const mark = vi.fn();
      const work = continueAccountCallback(controller.signal, mark);
      const denied = expectFailure(work, false);
      if (cancellation === "caller") controller.abort();
      else await vi.advanceTimersByTimeAsync(8_000);
      await denied;
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel });
      const getReader = vi.spyOn(body, "getReader");
      if (outcome === "reply")
        pending.resolve(new Response(body, { headers: { "content-type": "application/json" } }));
      else pending.reject(new Error("synthetic-private-late-preparation"));
      await pending.promise.catch(() => undefined);
      await Promise.resolve();
      expect(mark).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(getReader).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalledTimes(outcome === "reply" ? 1 : 0);
      expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      if (outcome === "failure") await body.cancel(); // Dispose the unreturned local fixture.
    },
  );

  it("orders preparation, marker and the sole CSRF-only callback POST with separate owned signals", async () => {
    const trace: string[] = [];
    const controller = new AbortController();
    const fetch = vi
      .fn()
      .mockImplementationOnce(() => {
        trace.push("prepare");
        return Promise.resolve(json(prepared));
      })
      .mockImplementationOnce(() => {
        trace.push("post");
        return Promise.resolve(json({ state: "identity_verified", next: "/account" }));
      });
    vi.stubGlobal("fetch", fetch);
    await continueAccountCallback(controller.signal, () => {
      trace.push("mark");
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    expect(trace).toEqual(["prepare", "mark", "post"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [getEndpoint, getOptions] = fetch.mock.calls[0] as [string, RequestInit];
    const [postEndpoint, postOptions] = fetch.mock.calls[1] as [string, RequestInit];
    expect(getEndpoint).toBe("/api/account/csrf");
    expect(getOptions.method).toBe("GET");
    expect(new Headers(getOptions.headers).get("accept")).toBe("application/json");
    expect(getOptions.body).toBeUndefined();
    expect(postEndpoint).toBe("/auth/callback");
    expect(postOptions.method).toBe("POST");
    expect(new Headers(postOptions.headers).get("accept")).toBe("application/json");
    expect(new Headers(postOptions.headers).get("content-type")).toBe(
      "application/x-www-form-urlencoded;charset=UTF-8",
    );
    expect(postOptions.body).toBeInstanceOf(URLSearchParams);
    expect([...(postOptions.body as URLSearchParams)]).toEqual([["csrf", csrf]]);
    expect(getOptions.signal).not.toBe(controller.signal);
    expect(postOptions.signal).not.toBe(controller.signal);
    expect(getOptions.signal).not.toBe(postOptions.signal);
    expect(getOptions.signal?.aborted).toBe(true);
    expect(postOptions.signal?.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
  });
});

describe("explicit account callback transport (mocked fetch; execution deferred)", () => {
  it("prepares once and posts only CSRF to the fixed same-origin endpoint", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(prepared))
      .mockResolvedValueOnce(json({ state: "identity_verified", next: "/account" }));
    vi.stubGlobal("fetch", fetch);
    const attempted = vi.fn();
    expect(await continueAccountCallback(new AbortController().signal, attempted)).toEqual({
      state: "identity_verified",
      next: "/account",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(attempted).toHaveBeenCalledTimes(1);
    const [getEndpoint, getOptions] = fetch.mock.calls[0] as [string, RequestInit];
    const [postEndpoint, postOptions] = fetch.mock.calls[1] as [string, RequestInit];
    expect(getEndpoint).toBe("/api/account/csrf");
    expect(getOptions.method).toBe("GET");
    expect(postEndpoint).toBe("/auth/callback");
    expect(postOptions.method).toBe("POST");
    expect(String(postOptions.body)).toBe(new URLSearchParams({ csrf }).toString());
    for (const options of [getOptions, postOptions]) {
      expect(options.credentials).toBe("same-origin");
      expect(options.cache).toBe("no-store");
      expect(options.redirect).toBe("error");
      expect(options.referrerPolicy).toBe("no-referrer");
    }
  });
  it("does not exchange after failed, malformed or oversized preparation", async () => {
    for (const response of [
      json({ error: "Account access is unavailable." }, 503),
      json({ ...prepared, code: "never-posted" }),
      new Response("not JSON", { headers: { "content-type": "text/html" } }),
      new Response("x".repeat(16_385), { headers: { "content-type": "application/json" } }),
      new Response("{}", {
        headers: { "content-type": "application/json", "content-length": "16385" },
      }),
    ]) {
      const fetch = vi.fn().mockResolvedValueOnce(response);
      vi.stubGlobal("fetch", fetch);
      const attempted = vi.fn();
      await expect(
        continueAccountCallback(new AbortController().signal, attempted),
      ).rejects.toMatchObject({ mutationAttempted: false });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(attempted).not.toHaveBeenCalled();
    }
  });
  it("marks uncertain POST results without an automatic retry or provider detail exposure", async () => {
    for (const outcome of [
      () => Promise.reject(new Error("provider-code-never-shown")),
      () => Promise.resolve(json({ state: "identity_verified", next: "https://hostile.invalid" })),
      () => Promise.resolve(json({ error: "provider-code-never-shown" }, 503)),
    ]) {
      const fetch = vi.fn().mockResolvedValueOnce(json(prepared)).mockImplementationOnce(outcome);
      vi.stubGlobal("fetch", fetch);
      try {
        await continueAccountCallback(new AbortController().signal, vi.fn());
        expect.fail("Unverified response was accepted");
      } catch (error) {
        expect(error).toBeInstanceOf(AccountContinuationFailed);
        expect(error).toMatchObject({ mutationAttempted: true });
        expect((error as Error).message).not.toContain("provider-code-never-shown");
      }
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
  it("preserves exact verified denial and cleanup outcomes, without retrying", async () => {
    for (const [body, expected] of [
      [{ error: "This account request could not be accepted." }, { state: "denied" }],
      [
        { error: "Account access could not be completed.", cleanup: "unknown" },
        { state: "cleanup", provider: "unknown" },
      ],
    ] as const) {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(json(prepared))
        .mockResolvedValueOnce(json(body, "cleanup" in body ? 503 : 403));
      vi.stubGlobal("fetch", fetch);
      expect(await continueAccountCallback(new AbortController().signal, vi.fn())).toEqual(
        expected,
      );
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
  it("never fetches for an already aborted control", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(continueAccountCallback(controller.signal, vi.fn())).rejects.toMatchObject({
      mutationAttempted: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("bounds a stalled preparation even if fetch ignores AbortSignal", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", fetch);
    const work = continueAccountCallback(new AbortController().signal, vi.fn());
    const rejected = expect(work).rejects.toMatchObject({ mutationAttempted: false });
    await vi.advanceTimersByTimeAsync(8_000);
    await rejected;
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("bounds stalled POST bodies and cancels the reader, reporting an unknown outcome", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"state":'));
      },
      cancel,
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(prepared))
      .mockResolvedValueOnce(
        new Response(stream, { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetch);
    const work = continueAccountCallback(new AbortController().signal, vi.fn());
    const rejected = expect(work).rejects.toMatchObject({ mutationAttempted: true });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(cancel).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("handles explicit abort after a POST may have started as unknown, not rollback", async () => {
    const controller = new AbortController();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(prepared))
      .mockImplementationOnce(() => {
        controller.abort();
        return new Promise(() => undefined);
      });
    vi.stubGlobal("fetch", fetch);
    await expect(continueAccountCallback(controller.signal, vi.fn())).rejects.toMatchObject({
      mutationAttempted: true,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
