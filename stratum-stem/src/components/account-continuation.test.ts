import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountContinuation } from "./account-continuation";
import {
  AccountContinuationFailed,
  continueAccountCallback,
} from "../lib/account-continuation-request";
import type { AccountReply } from "../lib/account-response-contract";

// Authored, NOT RUN. Minimal mocked hooks/JSX and an injected request, not a React
// renderer, Strict Mode scheduler, DOM, browser, accessibility or provider test.
const hooks = vi.hoisted(() => {
  const states: unknown[] = [];
  const refs: { current: unknown }[] = [];
  const effects: (() => void | (() => void))[] = [];
  const updates: unknown[] = [];
  let stateIndex = 0;
  let refIndex = 0;
  let effectIndex = 0;
  return {
    states,
    updates,
    reset() {
      states.length = 0;
      refs.length = 0;
      effects.length = 0;
      updates.length = 0;
    },
    begin() {
      stateIndex = 0;
      refIndex = 0;
      effectIndex = 0;
    },
    useState(initial: unknown) {
      const index = stateIndex++;
      if (index >= states.length) states.push(typeof initial === "function" ? initial() : initial);
      return [
        states[index],
        (value: unknown) => {
          states[index] = value;
          updates.push(value);
        },
      ];
    },
    useRef(initial: unknown) {
      const index = refIndex++;
      if (index >= refs.length) refs.push({ current: initial });
      return refs[index];
    },
    useEffect(setup: () => void | (() => void)) {
      const index = effectIndex++;
      effects[index] ??= setup;
    },
    mount() {
      return effects[0]?.();
    },
  };
});
vi.mock("react", () => ({
  useState: hooks.useState,
  useRef: hooks.useRef,
  useEffect: hooks.useEffect,
  useId: () => "synthetic-continuation",
}));
vi.mock("react/jsx-runtime", () => ({
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
}));
vi.mock("next/link", () => ({ default: "synthetic-link" }));
vi.mock("../lib/account-continuation-request", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/account-continuation-request")>()),
  continueAccountCallback: vi.fn(),
}));

const request = vi.mocked(continueAccountCallback);
const verified = { state: "identity_verified", next: "/account" } as const;
const cleanups = new Set<() => void>();
function render(enabled = true) {
  hooks.begin();
  return AccountContinuation({ enabled });
}
function mount() {
  const cleanup = hooks.mount();
  if (typeof cleanup !== "function") throw new Error("Synthetic lifecycle cleanup missing");
  const dispose = () => {
    cleanups.delete(dispose);
    cleanup();
  };
  cleanups.add(dispose);
  return dispose;
}
type Node = { type: unknown; props: Record<string, unknown> };
function find(value: unknown, type: string): Node | undefined {
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = find(child, type);
      if (found) return found;
    }
    return;
  }
  if (!value || typeof value !== "object" || !("type" in value) || !("props" in value)) return;
  const node = value as Node;
  return node.type === type ? node : find(node.props.children, type);
}
function action(tree: unknown): () => void {
  const handler = find(tree, "button")?.props.onClick;
  if (typeof handler !== "function") throw new Error("Synthetic explicit action missing");
  return handler as () => void;
}
function view() {
  return hooks.states[0];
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
beforeEach(() => {
  hooks.reset();
  request.mockReset();
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("window", new EventTarget());
  request.mockImplementation(async (_signal, mark) => {
    mark();
    return verified;
  });
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("explicit account continuation control (mocked hooks; execution deferred)", () => {
  it("performs no construction/mount/unmount request and blocks a retained pre-mount action", () => {
    const click = action(render());
    click();
    expect(request).not.toHaveBeenCalled();
    const dispose = mount();
    expect(request).not.toHaveBeenCalled();
    dispose();
    click();
    expect(request).not.toHaveBeenCalled();
  });

  it("captures disabled availability across prop changes and modeled lifecycle restart", () => {
    expect(find(render(false), "button")).toBeUndefined();
    const dispose = mount();
    expect(find(render(true), "button")).toBeUndefined();
    dispose();
    mount();
    expect(find(render(true), "button")).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    expect(view()).toBe("ready");
  });

  it("uses the same initially enabled availability for presentation and action after a prop change", async () => {
    render(true);
    mount();
    action(render(false))();
    await vi.waitFor(() => expect(view()).toBe("verified"));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("locks before the request and blocks synchronous reentry and duplicate retained clicks", async () => {
    const click = action(render());
    mount();
    const pending = deferred<AccountReply>();
    request.mockImplementationOnce((_signal, mark) => {
      click();
      mark();
      return pending.promise;
    });
    click();
    click();
    expect(request).toHaveBeenCalledTimes(1);
    expect(view()).toBe("working");
    expect(find(render(), "button")?.props.disabled).toBe(true);
    pending.resolve(verified);
    await vi.waitFor(() => expect(view()).toBe("verified"));
    click();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("permits only an explicit retry after known preparation failure", async () => {
    request.mockRejectedValueOnce(new AccountContinuationFailed(false));
    const click = action(render());
    mount();
    click();
    await vi.waitFor(() => expect(view()).toBe("prepare_failed"));
    expect(find(render(), "button")?.props.disabled).toBe(false);
    expect(request).toHaveBeenCalledTimes(1); // Rendering does not retry.
    click();
    await vi.waitFor(() => expect(view()).toBe("verified"));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "attempted error without marker",
      error: new AccountContinuationFailed(true),
      mark: false,
    },
    {
      name: "unclassified error without marker",
      error: new Error("synthetic-private-outcome"),
      mark: false,
    },
    {
      name: "marker followed by contradictory preparation error",
      error: new AccountContinuationFailed(false),
      mark: true,
    },
  ])(
    "keeps $name terminal across retained clicks and lifecycle restart",
    async ({ error, mark }) => {
      request.mockImplementationOnce(async (_signal, attempt) => {
        if (mark) attempt();
        throw error;
      });
      const click = action(render());
      const dispose = mount();
      click();
      await vi.waitFor(() => expect(view()).toBe("unknown"));
      click();
      dispose();
      mount();
      click();
      expect(request).toHaveBeenCalledTimes(1);
      expect(view()).toBe("unknown");
      expect(find(render(), "button")?.props.disabled).toBe(true);
    },
  );

  it.each([
    { reply: verified, expected: "verified" },
    { reply: { state: "denied" } as const, expected: "denied" },
    {
      reply: { state: "cleanup", provider: "provider_acknowledged" } as const,
      expected: "cleanup",
    },
    { reply: { state: "cleanup", provider: "unknown" } as const, expected: "unknown" },
    { reply: { state: "confirmation_requested" } as const, expected: "unknown" },
  ])(
    "keeps completed $expected terminal even with an absent injected attempt marker",
    async ({ reply, expected }) => {
      request.mockResolvedValueOnce(reply);
      const click = action(render());
      const dispose = mount();
      click();
      await vi.waitFor(() => expect(view()).toBe(expected));
      expect(find(render(), "button")?.props.disabled).toBe(true);
      const link = find(render(), "a");
      if (expected === "verified") expect(link?.props.href).toBe("/account");
      else expect(link).toBeUndefined();
      click();
      dispose();
      mount();
      click();
      expect(request).toHaveBeenCalledTimes(1);
      expect(find(render(), "a")).toBeUndefined();
    },
  );

  it.each(
    (["preparation", "post"] as const).flatMap((stage) =>
      (["reply", "failure"] as const).map((outcome) => ({ stage, outcome })),
    ),
  )(
    "aborts interrupted $stage and suppresses late $outcome without reopening on reactivation",
    async ({ stage, outcome }) => {
      const pending = deferred<AccountReply>();
      request.mockImplementationOnce((_signal, mark) => {
        if (stage === "post") mark();
        return pending.promise;
      });
      const click = action(render());
      const dispose = mount();
      click();
      const signal = request.mock.calls[0][0];
      dispose();
      expect(signal.aborted).toBe(true);
      mount();
      const updates = hooks.updates.length;
      if (outcome === "reply") pending.resolve(verified);
      else pending.reject(new AccountContinuationFailed(stage === "post"));
      await pending.promise.catch(() => undefined);
      // The await continuation was registered first; drain its catch/finally as well.
      await Promise.resolve();
      expect(hooks.updates).toHaveLength(updates);
      expect(view()).toBe(stage === "post" ? "unknown" : "interrupted");
      click();
      expect(request).toHaveBeenCalledTimes(1);
      expect(find(render(), "button")?.props.disabled).toBe(true);
    },
  );
});

const source = readFileSync(new URL("./account-continuation.tsx", import.meta.url), "utf8");
describe("account continuation static presentation boundary", () => {
  it("retains focused polite status, busy/disabled semantics and only a fixed explicit setup link", () => {
    expect(source).toContain('aria-live="polite"');
    expect(source).toContain('aria-atomic="true"');
    expect(source).toContain("status.current?.focus()");
    expect(source).toContain("tabIndex={-1}");
    expect(source).toContain('aria-busy={view === "working"}');
    expect(source).toContain("disabled={!visible || !ready}");
    expect(source).toContain('href="/account"');
    expect(source).toContain("void controller.start()");
  });
  it("contains no credentials, SDK, storage, direct fetch or automatic navigation", () => {
    for (const forbidden of [
      "<form",
      "<input",
      "@supabase",
      "localStorage",
      "sessionStorage",
      "window.location",
      "fetch(",
    ])
      expect(source).not.toContain(forbidden);
  });
});
