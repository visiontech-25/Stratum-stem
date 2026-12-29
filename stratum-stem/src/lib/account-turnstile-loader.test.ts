import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountTurnstileLoader, loadAccountTurnstile } from "./account-turnstile-loader";
import {
  ACCOUNT_TURNSTILE_SCRIPT,
  AccountCaptchaUnavailable,
  accountTurnstileApi,
  type AccountTurnstileApi,
} from "./account-turnstile-contract";

const policy = { reviewed: true, nonce: "n".repeat(32) };
function fixture() {
  const script = Object.assign(new EventTarget(), {
    src: "",
    async: true, // Dynamically created scripts default to async in browsers.
    defer: false,
    nonce: "",
    referrerPolicy: "",
    setAttribute: vi.fn(),
    remove: vi.fn(),
  });
  const createElement = vi.fn(() => script);
  const querySelector = vi.fn((): unknown => null);
  const append = vi.fn();
  const document = { createElement, querySelector, head: { append } } as unknown as Document;
  let supplied: unknown;
  let ready!: () => void;
  const api: AccountTurnstileApi = {
    ready: vi.fn((callback) => {
      ready = callback;
    }),
    render: vi.fn(() => "widget"),
    execute: vi.fn(),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  const readApi = vi.fn(() => supplied);
  const load = createAccountTurnstileLoader(document, readApi);
  const publish = () => {
    supplied = api;
    script.dispatchEvent(new Event("load"));
  };
  return {
    script,
    document,
    api,
    readApi,
    createElement,
    querySelector,
    append,
    load,
    publish,
    setApi: (value: unknown) => {
      supplied = value;
    },
    ready: () => ready(),
  };
}
function signal() {
  return new AbortController().signal;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("explicit account Turnstile loader (synthetic DOM/provider; execution deferred)", () => {
  it("constructs a loader without inspecting browser globals or adding a script", () => {
    const f = fixture();
    expect(f.readApi).not.toHaveBeenCalled();
    expect(f.querySelector).not.toHaveBeenCalled();
    expect(f.createElement).not.toHaveBeenCalled();
    expect(f.append).not.toHaveBeenCalled();
  });

  it("rejects disabled, malformed nonce and pre-aborted requests before DOM/provider access", async () => {
    const f = fixture();
    const abort = new AbortController();
    abort.abort();
    await expect(f.load(policy, abort.signal)).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    for (const supplied of [
      { ...policy, reviewed: false },
      { ...policy, reviewed: "true" },
      { ...policy, nonce: "x".repeat(31) },
      { ...policy, nonce: "x".repeat(33) },
      { ...policy, nonce: "-".repeat(32) },
      { ...policy, nonce: '"'.repeat(32) },
    ]) {
      await expect(f.load(supplied as typeof policy, signal())).rejects.toBeInstanceOf(
        AccountCaptchaUnavailable,
      );
    }
    expect(f.readApi).not.toHaveBeenCalled();
    expect(f.append).not.toHaveBeenCalled();
  });

  it("injects only the literal direct explicit URL with nonce and no-referrer", async () => {
    const f = fixture();
    const work = f.load(policy, signal());
    expect(f.createElement).toHaveBeenCalledWith("script");
    expect(f.append).toHaveBeenCalledWith(f.script);
    expect(f.script).toMatchObject({
      src: ACCOUNT_TURNSTILE_SCRIPT,
      async: false,
      defer: false,
      nonce: policy.nonce,
      referrerPolicy: "no-referrer",
    });
    expect(f.script.src).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    );
    expect(f.script.setAttribute).toHaveBeenCalledExactlyOnceWith(
      "data-account-turnstile-loader",
      "explicit",
    );
    f.publish();
    f.ready();
    expect(await work).toBe(f.api);
  });

  it("waits for both script load and explicit API readiness", async () => {
    const f = fixture();
    const delivered = vi.fn();
    const work = f.load(policy, signal()).then(delivered);
    await Promise.resolve();
    expect(delivered).not.toHaveBeenCalled();
    f.publish();
    await Promise.resolve();
    expect(delivered).not.toHaveBeenCalled();
    expect(f.api.ready).toHaveBeenCalledTimes(1);
    f.ready();
    await work;
    expect(delivered).toHaveBeenCalledExactlyOnceWith(f.api);
  });

  it("shares a single script/readiness promise between concurrent explicit callers", async () => {
    const f = fixture();
    const first = f.load(policy, signal());
    const second = f.load(policy, signal());
    expect(f.append).toHaveBeenCalledTimes(1);
    f.publish();
    f.ready();
    expect(await first).toBe(f.api);
    expect(await second).toBe(f.api);
    expect(f.api.ready).toHaveBeenCalledTimes(1);
    expect(await f.load(policy, signal())).toBe(f.api);
    expect(f.append).toHaveBeenCalledTimes(1);
  });

  it("rejects incompatible nonces without disrupting the original caller", async () => {
    const f = fixture();
    const first = f.load(policy, signal());
    await expect(f.load({ ...policy, nonce: "m".repeat(32) }, signal())).rejects.toBeInstanceOf(
      AccountCaptchaUnavailable,
    );
    expect(f.append).toHaveBeenCalledTimes(1);
    f.publish();
    f.ready();
    expect(await first).toBe(f.api);
  });

  it("does not adopt an already installed provider global", async () => {
    const f = fixture();
    f.setApi(f.api);
    await expect(f.load(policy, signal())).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.createElement).not.toHaveBeenCalled();
    expect(f.api.ready).not.toHaveBeenCalled();
    f.setApi(undefined);
    await expect(f.load(policy, signal())).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.createElement).not.toHaveBeenCalled();
  });

  it("does not adopt pre-existing compatible-looking or competing script nodes", async () => {
    const f = fixture();
    f.querySelector.mockReturnValue(f.script);
    await expect(f.load(policy, signal())).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.querySelector).toHaveBeenCalledWith(
      'script[data-account-turnstile-loader], script[src^="https://challenges.cloudflare.com/turnstile/"]',
    );
    expect(f.createElement).not.toHaveBeenCalled();
  });

  it("latches script errors, removes listeners/node and never automatically retries", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const remove = vi.spyOn(f.script, "removeEventListener");
    const work = f.load(policy, signal());
    const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    f.script.dispatchEvent(new Event("error"));
    await rejected;
    expect(f.script.remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    f.publish();
    expect(f.api.ready).not.toHaveBeenCalled();
    await expect(f.load(policy, signal())).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.append).toHaveBeenCalledTimes(1);
  });

  it("bounds a never-loading script to eight seconds", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const work = f.load(policy, signal());
    const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    await vi.advanceTimersByTimeAsync(8_000);
    await rejected;
    expect(f.script.remove).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    await expect(f.load(policy, signal())).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.append).toHaveBeenCalledTimes(1);
  });

  it("uses one deadline for loading and stalled readiness, and ignores late readiness", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const delivered = vi.fn();
    const work = f.load(policy, signal()).then(delivered);
    const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    await vi.advanceTimersByTimeAsync(7_000);
    f.publish();
    await vi.advanceTimersByTimeAsync(1_000);
    await rejected;
    f.ready();
    await Promise.resolve();
    expect(delivered).not.toHaveBeenCalled();
    expect(f.script.remove).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails closed on a missing or structurally incomplete API after load", async () => {
    for (const value of [undefined, null, {}, { ready: vi.fn() }, "provider-detail"]) {
      const f = fixture();
      const work = f.load(policy, signal());
      const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      f.setApi(value);
      f.script.dispatchEvent(new Event("load"));
      await rejected;
      expect(f.script.remove).toHaveBeenCalledTimes(1);
    }
  });

  it("converts readiness/global/DOM exceptions to a generic error without logging details", async () => {
    const detail = "provider-secret-detail";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const step of ["global", "query", "append", "ready"]) {
      const f = fixture();
      if (step === "global")
        f.readApi.mockImplementation(() => {
          throw new Error(detail);
        });
      if (step === "query")
        f.querySelector.mockImplementation(() => {
          throw new Error(detail);
        });
      if (step === "append")
        f.append.mockImplementation(() => {
          throw new Error(detail);
        });
      if (step === "ready")
        vi.mocked(f.api.ready).mockImplementation(() => {
          throw new Error(detail);
        });
      const work = f.load(policy, signal());
      const rejected = expect(work).rejects.toThrow("Account verification is unavailable.");
      if (step === "ready") f.publish();
      await rejected;
    }
    expect(log).not.toHaveBeenCalled();
  });

  it("cancels one wait without removing the shared script or cancelling another caller", async () => {
    const f = fixture();
    const abort = new AbortController();
    const remove = vi.spyOn(abort.signal, "removeEventListener");
    const first = f.load(policy, abort.signal);
    const rejected = expect(first).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    const second = f.load(policy, signal());
    abort.abort();
    await rejected;
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(f.script.remove).not.toHaveBeenCalled();
    f.publish();
    f.ready();
    expect(await second).toBe(f.api);
    expect(f.append).toHaveBeenCalledTimes(1);
  });

  it("continues only the bounded shared load when all callers abort, without retrying", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const abort = new AbortController();
    const work = f.load(policy, abort.signal);
    const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    abort.abort();
    await rejected;
    expect(f.script.remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(f.script.remove).toHaveBeenCalledTimes(1);
    await expect(f.load(policy, signal())).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.append).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles abort triggered synchronously by script insertion", async () => {
    const f = fixture();
    const abort = new AbortController();
    f.append.mockImplementation(() => {
      abort.abort();
    });
    await expect(f.load(policy, abort.signal)).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    f.publish();
    f.ready();
    expect(await f.load(policy, signal())).toBe(f.api);
    expect(f.append).toHaveBeenCalledTimes(1);
  });

  it("clears wait listeners and loader timers after ordinary readiness", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const abort = new AbortController();
    const remove = vi.spyOn(abort.signal, "removeEventListener");
    const work = f.load(policy, abort.signal);
    f.publish();
    f.ready();
    expect(await work).toBe(f.api);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    abort.abort();
    expect(f.script.remove).not.toHaveBeenCalled();
  });

  it("guards the production entrypoint when disabled, aborted or outside a browser", async () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
    await expect(loadAccountTurnstile(policy, signal())).rejects.toBeInstanceOf(
      AccountCaptchaUnavailable,
    );
    await expect(
      loadAccountTurnstile({ ...policy, reviewed: false }, signal()),
    ).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    const abort = new AbortController();
    abort.abort();
    await expect(loadAccountTurnstile(policy, abort.signal)).rejects.toBeInstanceOf(
      AccountCaptchaUnavailable,
    );
  });

  it("reuses the production document loader rather than inserting again", async () => {
    const f = fixture();
    const browser: { turnstile?: unknown } = {};
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", f.document);
    const first = loadAccountTurnstile(policy, signal());
    const second = loadAccountTurnstile(policy, signal());
    browser.turnstile = f.api;
    f.script.dispatchEvent(new Event("load"));
    f.ready();
    expect(await first).toBe(f.api);
    expect(await second).toBe(f.api);
    expect(f.append).toHaveBeenCalledTimes(1);
  });

  it("requires every documented API method without invoking it during validation", () => {
    const f = fixture();
    expect(accountTurnstileApi(f.api)).toBe(f.api);
    for (const method of ["ready", "render", "execute", "reset", "remove"] as const) {
      expect(() => accountTurnstileApi({ ...f.api, [method]: undefined })).toThrow(
        AccountCaptchaUnavailable,
      );
      expect(f.api[method]).not.toHaveBeenCalled();
    }
  });
});
