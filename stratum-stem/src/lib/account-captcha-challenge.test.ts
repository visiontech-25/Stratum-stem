import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireAccountCaptcha, type AccountCaptchaContainers } from "./account-captcha-challenge";
import type { AccountInitiation } from "./account-initiation-request";
import {
  AccountCaptchaUnavailable,
  type AccountTurnstileApi,
  type AccountTurnstileOptions,
} from "./account-turnstile-contract";

const preparation = {
  csrf: `${"c".repeat(43)}.${"m".repeat(43)}`,
  captchaSiteKey: "s".repeat(24),
  captchaBinding: "a".repeat(64),
};
function fixture() {
  const nodes = new Map<string, HTMLElement>();
  const document = {
    getElementById: vi.fn((id: string) => nodes.get(id) ?? null),
  } as unknown as Document;
  const node = (id: string) => {
    const element = {
      id,
      isConnected: true,
      ownerDocument: document,
      childNodes: [],
    } as unknown as HTMLElement;
    nodes.set(id, element);
    return element;
  };
  const application = node("captcha_application");
  const hosted = node("captcha_hosted");
  const entries: { selector: string; options: AccountTurnstileOptions; widget: string }[] = [];
  const api: AccountTurnstileApi = {
    ready: vi.fn(),
    render: vi.fn((selector, options) => {
      const widget = `widget_${entries.length}`;
      entries.push({ selector, options, widget });
      return widget;
    }),
    execute: vi.fn(),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  const containers = (command: AccountInitiation): AccountCaptchaContainers =>
    command === "signup" || command === "resend"
      ? { application, hosted }
      : command === "password"
        ? { hosted }
        : { application };
  const start = (command: AccountInitiation = "signup", signal = new AbortController().signal) =>
    acquireAccountCaptcha(command, preparation, containers(command), api, signal);
  const callback = (consumer: "application" | "hosted", token = `${consumer}-token`) => {
    const selector = consumer === "application" ? "#captcha_application" : "#captcha_hosted";
    entries.find((entry) => entry.selector === selector)!.options.callback(token);
  };
  return { api, entries, application, hosted, document, nodes, containers, start, callback };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-06T09:00:00Z"));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("one-shot independent account CAPTCHA challenges (mocked provider; execution deferred)", () => {
  it("rejects a pre-aborted call without rendering or executing", async () => {
    const f = fixture();
    const abort = new AbortController();
    abort.abort();
    await expect(f.start("signup", abort.signal)).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.api.render).not.toHaveBeenCalled();
    expect(f.api.execute).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("revalidates the operation and strict preparation before provider work", async () => {
    const f = fixture();
    for (const setup of [
      { ...preparation, extra: true },
      { ...preparation, captchaBinding: "G".repeat(64) },
      { ...preparation, captchaSiteKey: "short" },
      { ...preparation, csrf: "invalid" },
    ]) {
      await expect(
        acquireAccountCaptcha(
          "signup",
          setup,
          f.containers("signup"),
          f.api,
          new AbortController().signal,
        ),
      ).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    }
    await expect(f.start("logout" as AccountInitiation)).rejects.toBeInstanceOf(
      AccountCaptchaUnavailable,
    );
    expect(f.api.render).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects an incomplete provider API before rendering", async () => {
    const f = fixture();
    await expect(
      acquireAccountCaptcha(
        "signup",
        preparation,
        f.containers("signup"),
        { ...f.api, execute: undefined } as unknown as AccountTurnstileApi,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.api.render).not.toHaveBeenCalled();
  });

  it("requires exactly the operation's independent consumer containers", async () => {
    const f = fixture();
    const cases: [AccountInitiation, AccountCaptchaContainers][] = [
      ["signup", {}],
      ["signup", { application: f.application }],
      ["signup", { hosted: f.hosted }],
      ["resend", {}],
      ["resend", { application: f.application }],
      ["resend", { hosted: f.hosted }],
      [
        "resend",
        {
          application: f.application,
          hosted: f.hosted,
          extra: f.hosted,
        } as AccountCaptchaContainers,
      ],
      ["password", { application: f.application }],
      ["google", { hosted: f.hosted }],
      ["password", { application: f.application, hosted: f.hosted }],
      ["google", { application: f.application, hosted: f.hosted }],
      [
        "signup",
        {
          application: f.application,
          hosted: f.hosted,
          extra: f.hosted,
        } as AccountCaptchaContainers,
      ],
    ];
    for (const [command, containers] of cases) {
      await expect(
        acquireAccountCaptcha(
          command,
          preparation,
          containers,
          f.api,
          new AbortController().signal,
        ),
      ).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    }
    expect(f.api.render).not.toHaveBeenCalled();
  });

  it("requires connected uniquely resolved empty containers with safe selector identifiers", async () => {
    for (const mode of [
      "detached",
      "empty-id",
      "unsafe-id",
      "long-id",
      "different-node",
      "nonempty",
    ]) {
      const f = fixture();
      if (mode === "detached") Object.assign(f.application, { isConnected: false });
      if (mode === "empty-id") f.application.id = "";
      if (mode === "unsafe-id") f.application.id = "captcha],iframe";
      if (mode === "long-id") f.application.id = "x".repeat(129);
      if (mode === "different-node") f.nodes.delete(f.application.id);
      if (mode === "nonempty") Object.assign(f.application, { childNodes: [{}] });
      await expect(f.start("google")).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      expect(f.api.render).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it.each(["signup", "resend"] as const)(
    "rejects %s aliases or containers from different documents before rendering",
    async (command) => {
      const f = fixture();
      await expect(
        acquireAccountCaptcha(
          command,
          preparation,
          { application: f.application, hosted: f.application },
          f.api,
          new AbortController().signal,
        ),
      ).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      Object.assign(f.hosted, { ownerDocument: { getElementById: () => f.hosted } });
      await expect(f.start(command)).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      expect(f.api.render).not.toHaveBeenCalled();
    },
  );

  it.each(["signup", "resend"] as const)(
    "synchronously locks %s containers against concurrent independent attempts",
    async (command) => {
      const f = fixture();
      const abort = new AbortController();
      const work = f.start(command, abort.signal);
      const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      await expect(f.start()).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      await expect(f.start("resend")).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      await expect(f.start("google")).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      expect(f.api.render).toHaveBeenCalledTimes(2);
      abort.abort();
      await rejected;
      expect(f.api.remove).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["signup", "resend"] as const)(
    "uses exact %s action/binding, visible execute mode and no hidden field or automatic refresh/retry",
    async (command) => {
      const f = fixture();
      const work = f.start(command);
      expect(f.entries.map((entry) => entry.selector)).toEqual([
        "#captcha_application",
        "#captcha_hosted",
      ]);
      for (const entry of f.entries)
        expect(entry.options).toMatchObject({
          sitekey: preparation.captchaSiteKey,
          action: `account_${command}`,
          cData: preparation.captchaBinding,
          execution: "execute",
          appearance: "execute",
          retry: "never",
          "refresh-expired": "never",
          "refresh-timeout": "never",
          "response-field": false,
        });
      expect(f.api.execute).toHaveBeenNthCalledWith(1, "#captcha_application");
      expect(f.api.execute).toHaveBeenNthCalledWith(2, "#captcha_hosted");
      expect(f.api.ready).not.toHaveBeenCalled();
      expect(f.api.reset).not.toHaveBeenCalled();
      f.callback("application");
      f.callback("hosted");
      (await work).dispose();
    },
  );

  it.each(["signup", "resend"] as const)(
    "waits for two independent %s tokens and returns them exactly once",
    async (command) => {
      const f = fixture();
      const delivered = vi.fn();
      const work = f.start(command).then((lease) => {
        delivered();
        return lease;
      });
      f.callback("application");
      await Promise.resolve();
      expect(delivered).not.toHaveBeenCalled();
      f.callback("hosted");
      const lease = await work;
      expect(lease.take()).toEqual({ application: "application-token", hosted: "hosted-token" });
      expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
      expect(f.api.remove).toHaveBeenNthCalledWith(1, "widget_0");
      expect(f.api.remove).toHaveBeenNthCalledWith(2, "widget_1");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("acquires only a hosted token for an existing password sign-in", async () => {
    const f = fixture();
    const work = f.start("password");
    f.callback("hosted");
    expect((await work).take()).toEqual({ hosted: "hosted-token" });
    expect(f.entries).toHaveLength(1);
    expect(f.entries[0].options.action).toBe("account_password");
    expect(f.api.execute).toHaveBeenCalledExactlyOnceWith("#captcha_hosted");
  });

  it("acquires only an application token for Google initiation", async () => {
    const f = fixture();
    const work = f.start("google");
    f.callback("application");
    expect((await work).take()).toEqual({ application: "application-token" });
    expect(f.entries).toHaveLength(1);
    expect(f.entries[0].options.action).toBe("account_google");
    expect(f.api.execute).toHaveBeenCalledExactlyOnceWith("#captcha_application");
  });

  it.each(["signup", "resend"] as const)(
    "rejects equal tokens across %s consumers without releasing them",
    async (command) => {
      const f = fixture();
      const work = f.start(command);
      const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      f.callback("hosted", "same-token");
      f.callback("application", "same-token");
      await rejected;
      expect(f.api.remove).toHaveBeenCalledTimes(2);
      expect(f.api.reset).not.toHaveBeenCalled();
    },
  );

  it("rejects malformed, empty, nonstring or oversized token callbacks", async () => {
    for (const token of ["", "contains space", "bad+token", "x".repeat(2049), null, 3]) {
      const f = fixture();
      const work = f.start("google");
      const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      f.callback("application", token as string);
      await rejected;
      expect(f.api.remove).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("accepts the token character/length boundary without trimming or rewriting", async () => {
    const f = fixture();
    const token = `${"x".repeat(2044)}_.-a`;
    const work = f.start("google");
    f.callback("application", token);
    expect((await work).take()).toEqual({ application: token });
    expect(token).toHaveLength(2048);
  });

  it("fails closed on a duplicate success callback before the other token arrives", async () => {
    const f = fixture();
    const work = f.start();
    const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    f.callback("application");
    f.callback("application", "new-token");
    await rejected;
    f.callback("hosted");
    expect(f.api.remove).toHaveBeenCalledTimes(2);
  });

  it("invalidates a resolved lease on duplicate success rather than replacing its token", async () => {
    const f = fixture();
    const work = f.start("google");
    f.callback("application");
    const lease = await work;
    f.callback("application", "replacement-token");
    expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
    expect(f.api.remove).toHaveBeenCalledTimes(1);
  });

  it("rejects success delivered during render before explicit execution and cleans a late widget ID", async () => {
    const f = fixture();
    vi.mocked(f.api.render).mockImplementation((selector, options) => {
      options.callback("unexpected-token");
      return "late-widget";
    });
    await expect(f.start("google")).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.api.execute).not.toHaveBeenCalled();
    expect(f.api.remove).toHaveBeenCalledExactlyOnceWith("late-widget");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("renders both consumers before execute and supports synchronous execute callbacks", async () => {
    const f = fixture();
    vi.mocked(f.api.execute).mockImplementation((selector) => {
      expect(f.entries).toHaveLength(2);
      f.entries
        .find((entry) => entry.selector === selector)!
        .options.callback(`${selector.slice(1)}-token`);
    });
    const lease = await f.start();
    expect(lease.take()).toEqual({
      application: "captcha_application-token",
      hosted: "captcha_hosted-token",
    });
    expect(f.api.execute).toHaveBeenCalledTimes(2);
  });

  it.each(["signup", "resend"] as const)(
    "bounds stalled %s challenges to two minutes even if only one token arrives",
    async (command) => {
      const f = fixture();
      const work = f.start(command);
      const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      f.callback("application");
      await vi.advanceTimersByTimeAsync(120_000);
      await rejected;
      f.callback("hosted");
      expect(f.api.remove).toHaveBeenCalledTimes(2);
      expect(f.api.reset).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["signup", "resend"] as const)(
    "ages a completed %s pair from the first token, not the last token",
    async (command) => {
      const f = fixture();
      const work = f.start(command);
      f.callback("application");
      await vi.advanceTimersByTimeAsync(60_000);
      f.callback("hosted");
      const lease = await work;
      await vi.advanceTimersByTimeAsync(180_000);
      expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
      expect(f.api.remove).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("accepts a lease strictly before its conservative four-minute cutoff", async () => {
    const f = fixture();
    const work = f.start("google");
    f.callback("application");
    const lease = await work;
    await vi.advanceTimersByTimeAsync(239_999);
    expect(lease.take()).toEqual({ application: "application-token" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("also checks age at take when wall-clock expiry precedes timer delivery", async () => {
    const f = fixture();
    const work = f.start("google");
    f.callback("application");
    const lease = await work;
    vi.setSystemTime(Date.now() + 240_000);
    expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
    expect(f.api.remove).toHaveBeenCalledTimes(1);
  });

  it.each(["signup", "resend"] as const)(
    "turns %s error, expiry and interactive timeout into terminal generic failures with no reset",
    async (command) => {
      for (const event of ["error-callback", "expired-callback", "timeout-callback"] as const) {
        const f = fixture();
        const work = f.start(command);
        const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
        const result = f.entries[0].options[event]();
        if (event === "error-callback") expect(result).toBe(true);
        await rejected;
        expect(f.api.remove).toHaveBeenCalledTimes(2);
        expect(f.api.reset).not.toHaveBeenCalled();
        expect(f.api.execute).toHaveBeenCalledTimes(2);
      }
    },
  );

  it.each(["google", "signup", "resend"] as const)(
    "invalidates ready %s leases when a provider expiry/error/timeout arrives before take",
    async (command) => {
      for (const event of ["error-callback", "expired-callback", "timeout-callback"] as const) {
        const f = fixture();
        const work = f.start(command);
        f.callback("application");
        if (command !== "google") f.callback("hosted");
        const lease = await work;
        f.entries[0].options[event]();
        expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
        expect(f.api.remove).toHaveBeenCalledTimes(command === "google" ? 1 : 2);
        expect(vi.getTimerCount()).toBe(0);
        expect(f.api.reset).not.toHaveBeenCalled();
      }
    },
  );

  it.each(["signup", "resend"] as const)(
    "aborts pending %s challenges, removes widgets/listeners and ignores late callbacks",
    async (command) => {
      const f = fixture();
      const abort = new AbortController();
      const remove = vi.spyOn(abort.signal, "removeEventListener");
      const work = f.start(command, abort.signal);
      const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      abort.abort();
      await rejected;
      f.callback("application");
      f.callback("hosted");
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(f.api.remove).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["google", "signup", "resend"] as const)(
    "invalidates an already resolved %s lease when its control aborts or unmounts",
    async (command) => {
      const f = fixture();
      const abort = new AbortController();
      const work = f.start(command, abort.signal);
      f.callback("application");
      if (command !== "google") f.callback("hosted");
      const lease = await work;
      abort.abort();
      expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
      expect(f.api.remove).toHaveBeenCalledTimes(command === "google" ? 1 : 2);
      expect(f.api.reset).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("disposes idempotently and keeps callbacks from a disposed attempt out of a later explicit attempt", async () => {
    const f = fixture();
    const first = f.start("google");
    f.callback("application");
    const lease = await first;
    const old = f.entries[0].options;
    lease.dispose();
    lease.dispose();
    const next = f.start("google");
    old.callback("late-token");
    old["expired-callback"]();
    expect(f.api.remove).toHaveBeenCalledTimes(1);
    f.entries[1].options.callback("fresh-token");
    expect((await next).take()).toEqual({ application: "fresh-token" });
    expect(f.api.remove).toHaveBeenCalledTimes(2);
    expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
  });

  it("fails closed and retains container exclusion after an unacknowledged render", async () => {
    for (const result of ["throws", "", "x".repeat(257), undefined]) {
      const f = fixture();
      vi.mocked(f.api.render).mockImplementation(() => {
        if (result === "throws") throw new Error("provider-detail");
        return result as string;
      });
      await expect(f.start("google")).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      await expect(f.start("google")).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
      expect(f.api.render).toHaveBeenCalledTimes(1);
      expect(f.api.execute).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("rejects duplicated provider widget IDs and removes only the known distinct ID", async () => {
    const f = fixture();
    vi.mocked(f.api.render).mockReturnValue("same-widget");
    await expect(f.start()).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.api.remove).toHaveBeenCalledExactlyOnceWith("same-widget");
    expect(f.api.execute).not.toHaveBeenCalled();
    await expect(f.start()).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.api.render).toHaveBeenCalledTimes(2);
  });

  it("cleans known widgets on execute exceptions without repeating execute", async () => {
    const f = fixture();
    vi.mocked(f.api.execute).mockImplementation(() => {
      throw new Error("provider-detail");
    });
    await expect(f.start()).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.api.execute).toHaveBeenCalledTimes(1);
    expect(f.api.remove).toHaveBeenCalledTimes(2);
    expect(f.api.reset).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a container unavailable after removal uncertainty and does not repeat cleanup", async () => {
    const f = fixture();
    vi.mocked(f.api.remove).mockImplementation(() => {
      throw new Error("provider-detail");
    });
    const work = f.start("google");
    f.callback("application");
    const lease = await work;
    expect(lease.take()).toEqual({ application: "application-token" });
    lease.dispose();
    await expect(f.start("google")).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.api.render).toHaveBeenCalledTimes(1);
    expect(f.api.remove).toHaveBeenCalledTimes(1);
    expect(() => lease.take()).toThrow(AccountCaptchaUnavailable);
  });

  it("handles synchronous abort during rendering or execution without continuing provider work", async () => {
    for (const phase of ["render", "execute"]) {
      const f = fixture();
      const abort = new AbortController();
      if (phase === "render") {
        vi.mocked(f.api.render).mockImplementation(() => {
          abort.abort();
          return "late-widget";
        });
      } else
        vi.mocked(f.api.execute).mockImplementation(() => {
          abort.abort();
        });
      await expect(f.start("signup", abort.signal)).rejects.toBeInstanceOf(
        AccountCaptchaUnavailable,
      );
      expect(f.api.execute).toHaveBeenCalledTimes(phase === "render" ? 0 : 1);
      expect(f.api.remove).toHaveBeenCalledTimes(phase === "render" ? 1 : 2);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("does not fetch, navigate, persist tokens or log provider failures in this helper", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const f = fixture();
    const work = f.start("google");
    const rejected = expect(work).rejects.toBeInstanceOf(AccountCaptchaUnavailable);
    expect(f.entries[0].options["error-callback"]()).toBe(true);
    await rejected;
    expect(fetch).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    // Synthetic containers have no browser storage/navigation implementation. This is not a live provider privacy audit.
    expect(f.entries[0].options["response-field"]).toBe(false);
  });
});
