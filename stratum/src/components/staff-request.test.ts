import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { navigateStaff, staffNavigationFailureMessage, useStaffRequest } from "./staff-request";
import type { StaffClientCommand } from "../lib/staff-response-contract";

// A minimal mocked-hook seam, not a React renderer or a browser/accessibility test.
// Keep the actual request loop, bounded response reader and command parser intact.
const hooks = vi.hoisted(() => {
  const states: unknown[] = [];
  const refs: { current: unknown }[] = [];
  let stateIndex = 0;
  let refIndex = 0;
  let effect: (() => void | (() => void)) | undefined;
  return {
    states,
    reset() {
      states.length = 0;
      refs.length = 0;
      effect = undefined;
    },
    begin() {
      stateIndex = 0;
      refIndex = 0;
    },
    useState(initial: unknown) {
      const index = stateIndex++;
      if (index >= states.length) states.push(initial);
      return [
        states[index],
        (value: unknown) => {
          states[index] = value;
        },
      ];
    },
    useRef(initial: unknown) {
      const index = refIndex++;
      if (index >= refs.length) refs.push({ current: initial });
      return refs[index];
    },
    useEffect(setup: () => void | (() => void)) {
      effect ??= setup;
    },
    mount() {
      return effect?.();
    },
  };
});
vi.mock("react", () => ({
  useState: hooks.useState,
  useRef: hooks.useRef,
  useEffect: hooks.useEffect,
  useCallback: <Callback extends (...arguments_: never[]) => unknown>(callback: Callback) =>
    callback,
}));

const csrf = `${"a".repeat(43)}.${"b".repeat(43)}`;
const id = "10000000-0000-4000-8000-000000000001";
const projection = { current_session_id: id, sessions: [], more_available: false };
const acknowledged = {
  ok: true,
  privateRevoked: true,
  providerAcknowledged: true,
  next: "/login",
  message: "Private revocation committed and Auth acknowledged revocation.",
};
const partial = {
  ok: true,
  privateRevoked: true,
  providerAcknowledged: false,
  next: "/mfa",
  message:
    "Private revocation committed. Auth revocation was not acknowledged; retry Auth sign-out on the MFA screen.",
};
const mutations: { command: StaffClientCommand; fields: Record<string, string>; body: object }[] = [
  {
    command: "password",
    fields: { email: "synthetic@example.invalid", password: "synthetic-only" },
    body: { ok: true, next: "/mfa" },
  },
  {
    command: "google",
    fields: {},
    body: {
      ok: true,
      providerUrl: "https://auth.example.invalid/auth/v1/authorize?provider=google",
    },
  },
  { command: "admit", fields: { code: "012345", factor_id: id }, body: { ok: true, next: "/" } },
  { command: "cancel", fields: {}, body: { ok: true, next: "/login", providerAcknowledged: true } },
  { command: "logout", fields: { kind: "logout" }, body: acknowledged },
  {
    command: "revoke",
    fields: { kind: "revoke", session_id: id, code: "012345", factor_id: id },
    body: {
      ok: true,
      privateRevoked: true,
      providerAcknowledged: null,
      message:
        "The selected private session is revoked. No provider-session revocation is claimed.",
    },
  },
  {
    command: "revoke_all",
    fields: { kind: "revoke_all", code: "012345", factor_id: id },
    body: partial,
  },
];

function json(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function token() {
  return json({ ok: true, csrf });
}
function StaffRequestHarness(enabled = true) {
  hooks.begin();
  return useStaffRequest(enabled);
}
const cleanups = new Set<() => void>();
function mount() {
  const cleanup = hooks.mount();
  if (typeof cleanup === "function") cleanups.add(cleanup);
  return cleanup;
}
function startFixture(initial: Promise<Response> = Promise.resolve(token())) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(initial);
  vi.stubGlobal("fetch", fetch);
  StaffRequestHarness();
  const cleanup = mount();
  return { fetch, render: StaffRequestHarness, cleanup };
}
async function fixture() {
  const f = startFixture();
  await vi.waitFor(() => expect(f.render().ready).toBe(true));
  return f;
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
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("private local navigation (synthetic window; execution deferred)", () => {
  it.each(["/login", "/mfa", "/sessions"])("assigns only the fixed destination %s", (next) => {
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    expect(navigateStaff(next)).toBe(true);
    expect(assign).toHaveBeenCalledExactlyOnceWith(next);
    // A returned assignment is not evidence that a browser loaded the destination.
  });

  it.each([
    undefined,
    null,
    false,
    0,
    {},
    ["/login"],
    "",
    "/setup",
    "/login?next=/sessions",
    "/mfa#main",
    " /sessions",
    "/sessions/",
    "//example.invalid/login",
    "https://example.invalid/login",
    "javascript:alert(1)",
  ])("denies unsupported destination %# without assignment", (next) => {
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    expect(navigateStaff(next)).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });

  it("does not coerce an unsupported destination", () => {
    const toString = vi.fn(() => "/login");
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    expect(navigateStaff({ toString })).toBe(false);
    expect(toString).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("contains synchronous assignment failure without retry or exposing its details", () => {
    const assign = vi.fn(() => {
      throw new Error("Synthetic navigation failure detail");
    });
    vi.stubGlobal("window", { location: { assign } });
    expect(navigateStaff("/login")).toBe(false);
    expect(assign).toHaveBeenCalledExactlyOnceWith("/login");
    expect(staffNavigationFailureMessage).toContain("The response was accepted");
    expect(staffNavigationFailureMessage).toContain("No operation was repeated");
    expect(staffNavigationFailureMessage).not.toContain("Synthetic navigation failure detail");
  });

  it("keeps an accepted mutation terminal after assignment failure and fallback publication", async () => {
    const f = await fixture();
    f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(acknowledged));
    const result = await f.render().submit("logout", { kind: "logout" });
    expect(result).toEqual(acknowledged);
    const assign = vi.fn(() => {
      throw new Error("Synthetic assignment denial");
    });
    vi.stubGlobal("window", { location: { assign } });
    if (result && !navigateStaff(result.next)) f.render().setMessage(staffNavigationFailureMessage);
    expect(f.render()).toMatchObject({
      ready: false,
      busy: false,
      message: staffNavigationFailureMessage,
    });
    expect(await f.render().submit("logout", { kind: "logout" })).toBeNull();
    expect(await f.render().submit("list", { kind: "list" })).toBeNull();
    expect(assign).toHaveBeenCalledExactlyOnceWith("/login");
    expect(f.fetch).toHaveBeenCalledTimes(3);
    // Synthetic assignment and hooks prove neither provider revocation nor browser navigation.
  });

  it("wires the fixed fallback only after accepted local responses, retaining provider acknowledgement gates", () => {
    const source = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
    const login = source("./staff-login.tsx");
    const mfa = source("./staff-mfa.tsx");
    const sessions = source("./staff-sessions.tsx");
    const fallback =
      /if\s*\(result && owns\(current\) && !navigateStaff\(result.next\)\)\s*request.setMessage\(staffNavigationFailureMessage\);/g;
    expect(login.match(fallback)).toHaveLength(1);
    expect(mfa.match(fallback)).toHaveLength(2);
    expect(sessions).toMatch(
      /if\s*\(result\?\.providerAcknowledged === true && !navigateStaff\(result.next\)\)\s*request.setMessage\(staffNavigationFailureMessage\);/,
    );
    expect(sessions).toMatch(
      /if\s*\(result.providerAcknowledged === true && !navigateStaff\(result.next\)\)\s*request.setMessage\(staffNavigationFailureMessage\);/,
    );
    // Static wiring is not rendered component, live-region or browser evidence.
  });
});

describe("private client request lifecycle (mocked hooks/transport; execution deferred)", () => {
  it("does not prepare tokens or submit identity requests when runtime setup is incomplete", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    StaffRequestHarness(false);
    mount();
    const request = StaffRequestHarness(false);
    expect(request.ready).toBe(false);
    expect(request.canSubmit()).toBe(false);
    expect(request.message).toBe("Sign-in is not available yet.");
    expect(
      await request.submit("password", {
        email: "synthetic@example.invalid",
        password: "synthetic-only",
      }),
    ).toBeNull();
    expect(await request.submit("google", {})).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not submit before the initial protected-form preparation completes", async () => {
    const waiting = deferred<Response>();
    const f = startFixture(waiting.promise);
    expect(f.render()).toMatchObject({ ready: false, busy: false });
    expect(await f.render().submit("cancel", {})).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(1);
    waiting.resolve(token());
    await vi.waitFor(() => expect(f.render().ready).toBe(true));
    expect(f.render().message).toBe("Protected form ready.");
  });

  it.each(["rejected", "invalid-nonce", "missing-nonce", "extra-field", "http-error"] as const)(
    "keeps initial preparation disabled for %s without posting",
    async (variant) => {
      const initial =
        variant === "rejected"
          ? Promise.reject(new Error("Synthetic preparation failure"))
          : Promise.resolve(
              variant === "invalid-nonce"
                ? json({ ok: true, csrf: "invalid" })
                : variant === "missing-nonce"
                  ? json({ ok: true })
                  : variant === "extra-field"
                    ? json({ ok: true, csrf, unexpected: true })
                    : json({ ok: true, csrf }, 503),
            );
      const f = startFixture(initial);
      await vi.waitFor(() => expect(f.render().message).toContain("No operation was submitted"));
      expect(f.render()).toMatchObject({ ready: false, busy: false });
      expect(await f.render().submit("cancel", {})).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["success", "rejected"] as const)(
    "ignores %s from obsolete initial preparation after the replacement is ready",
    async (outcome) => {
      const previous = deferred<Response>();
      const current = deferred<Response>();
      const f = startFixture(previous.promise);
      if (typeof f.cleanup === "function") f.cleanup();
      f.fetch.mockReturnValueOnce(current.promise);
      mount();
      expect(f.render()).toMatchObject({ ready: false, busy: false });
      current.resolve(token());
      await vi.waitFor(() => expect(f.render().ready).toBe(true));
      const state = [...hooks.states];
      if (outcome === "success") {
        const response = token();
        const cancel = vi.spyOn(response.body!, "cancel");
        previous.resolve(response);
        await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
      } else {
        previous.reject(new Error("Synthetic obsolete preparation denial"));
        await expect(previous.promise).rejects.toThrow("Synthetic obsolete preparation denial");
      }
      expect(hooks.states).toEqual(state);
      expect(f.render().message).toBe("Protected form ready.");
      expect(f.fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
      expect(f.fetch).toHaveBeenCalledTimes(2);
      expect(f.fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
    },
  );

  it.each(["initial", "list", "factors"] as const)(
    "invalidates a retained ready handler after %s preparation/read until the new nonce settles",
    async (source) => {
      const f = await fixture();
      if (source !== "initial") {
        f.fetch
          .mockResolvedValueOnce(token())
          .mockResolvedValueOnce(
            json(source === "list" ? { ok: true, projection } : { ok: true, factors: [{ id }] }),
          );
        expect(
          await f.render().submit(source, source === "list" ? { kind: "list" } : {}),
        ).not.toBeNull();
      }
      const previous = f.render();
      const current = deferred<Response>();
      const count = f.fetch.mock.calls.length;
      if (typeof f.cleanup === "function") f.cleanup();
      f.fetch.mockReturnValueOnce(current.promise);
      mount();
      expect(f.render()).toMatchObject({ ready: false, busy: false });
      expect(await previous.submit("cancel", {})).toBeNull();
      expect(await f.render().submit("cancel", {})).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(count + 1);
      current.resolve(token());
      await vi.waitFor(() => expect(f.render().ready).toBe(true));
      f.fetch
        .mockResolvedValueOnce(token())
        .mockResolvedValueOnce(json({ ok: true, next: "/login", providerAcknowledged: true }));
      expect(await f.render().submit("cancel", {})).not.toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(count + 3);
    },
  );

  it("keeps a previously ready handler disabled after replacement preparation fails", async () => {
    const f = await fixture();
    const previous = f.render();
    const current = deferred<Response>();
    if (typeof f.cleanup === "function") f.cleanup();
    f.fetch.mockReturnValueOnce(current.promise);
    mount();
    expect(await previous.submit("cancel", {})).toBeNull();
    current.reject(new Error("Synthetic replacement preparation denial"));
    await vi.waitFor(() => expect(f.render().message).toContain("No operation was submitted"));
    expect(f.render()).toMatchObject({ ready: false, busy: false });
    expect(await previous.submit("cancel", {})).toBeNull();
    expect(await f.render().submit("cancel", {})).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it.each(mutations)(
    "preserves a settled $command outcome without preparing or reopening after effect reactivation",
    async ({ command, fields, body }) => {
      const f = await fixture();
      const previous = f.render();
      f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(body));
      expect(await previous.submit(command, fields)).toEqual(body);
      const message = f.render().message;
      if (typeof f.cleanup === "function") f.cleanup();
      mount();
      expect(f.render()).toMatchObject({ ready: false, busy: false, message });
      expect(await previous.submit(command, fields)).toBeNull();
      expect(await f.render().submit("list", { kind: "list" })).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(3);
    },
  );

  it.each(
    [
      {
        command: "cancel",
        fields: {},
        body: { ok: true, next: "/login", providerAcknowledged: true },
      },
      { command: "list", fields: { kind: "list" }, body: { ok: true, projection } },
      { command: "factors", fields: {}, body: { ok: true, factors: [{ id }] } },
    ].flatMap((input) => (["nonce", "post"] as const).map((stage) => ({ ...input, stage }))),
  )(
    "keeps interrupted $command disabled across reactivation at a $stage wait",
    async ({ command, fields, body, stage }) => {
      const f = await fixture();
      const previous = f.render();
      const waiting = deferred<Response>();
      if (stage === "post") f.fetch.mockResolvedValueOnce(token());
      f.fetch.mockReturnValueOnce(waiting.promise);
      const operation = previous.submit(
        command as StaffClientCommand,
        fields as Record<string, string>,
      );
      const count = stage === "post" ? 3 : 2;
      await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(count));
      if (typeof f.cleanup === "function") f.cleanup();
      mount();
      const state = [...hooks.states];
      expect(f.render()).toMatchObject({ ready: false, busy: false });
      expect(f.render().message).toContain("previous request was interrupted");
      expect(await previous.submit("cancel", {})).toBeNull();
      expect(await f.render().submit("cancel", {})).toBeNull();
      // A late valid read must not confer continuation in the replacement lifecycle.
      waiting.resolve(stage === "post" ? json(body) : token());
      expect(await operation).toBeNull();
      expect(hooks.states).toEqual(state);
      expect(f.fetch.mock.calls[count - 1][1]!.signal!.aborted).toBe(true);
      expect(await f.render().submit("cancel", {})).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(count);
      if (stage === "nonce")
        expect(f.fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
      // Mocked reactivation is not actual React scheduling, browser timing or rollback evidence.
    },
  );

  it.each(mutations)(
    "keeps the mounted form terminal after a validated $command mutation",
    async ({ command, fields, body }) => {
      const f = await fixture();
      f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(body));
      expect(await f.render().submit(command, fields)).toEqual(body);
      expect(f.render()).toMatchObject({ ready: false, busy: false });
      const count = f.fetch.mock.calls.length;
      expect(await f.render().submit(command, fields)).toBeNull();
      // A different command also cannot bypass the terminal mutation state.
      expect(await f.render().submit("list", { kind: "list" })).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(count);
    },
  );

  it("uses a fresh signed nonce and fixed same-origin no-store transport for each POST", async () => {
    const f = await fixture();
    const nextCsrf = `${"c".repeat(43)}.${"d".repeat(43)}`;
    f.fetch
      .mockResolvedValueOnce(json({ ok: true, csrf: nextCsrf }))
      .mockResolvedValueOnce(json({ ok: true, next: "/mfa" }));
    await f.render().submit("password", {
      email: "synthetic@example.invalid",
      password: "synthetic-only",
      csrf: "untrusted",
    });
    expect(f.fetch.mock.calls[1]).toEqual([
      "/auth/csrf",
      expect.objectContaining({
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: expect.any(AbortSignal),
      }),
    ]);
    const [endpoint, init] = f.fetch.mock.calls[2];
    expect(endpoint).toBe("/auth/password");
    expect(init).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: expect.any(AbortSignal),
    });
    expect((init!.body as URLSearchParams).get("csrf")).toBe(nextCsrf);
    expect((init!.body as URLSearchParams).get("password")).toBe("synthetic-only");
  });

  it.each<{ command: StaffClientCommand; fields: Record<string, string>; body: object }>([
    {
      command: "password",
      fields: { email: "synthetic@example.invalid", password: "synthetic-only" },
      body: { ok: true, next: "/mfa" },
    },
    { command: "admit", fields: { code: "012345", factor_id: id }, body: { ok: true, next: "/" } },
    {
      command: "revoke",
      fields: { kind: "revoke", session_id: id, code: "012345", factor_id: id },
      body: mutations[5].body,
    },
    { command: "logout", fields: { kind: "logout" }, body: acknowledged },
    { command: "list", fields: { kind: "list" }, body: { ok: true, projection } },
  ] satisfies { command: StaffClientCommand; fields: Record<string, string>; body: object }[])(
    "snapshots $command fields before a pending nonce read",
    async ({ command, fields, body }) => {
      const f = await fixture();
      const waiting = deferred<Response>();
      const supplied: Record<string, string> = { ...fields };
      const original = { ...supplied };
      f.fetch.mockReturnValueOnce(waiting.promise).mockResolvedValueOnce(json(body));
      const operation = f.render().submit(command, supplied);
      try {
        expect(f.render().busy).toBe(true);
        expect(f.fetch).toHaveBeenCalledTimes(2);
        for (const key of Object.keys(supplied)) delete supplied[key];
        Object.assign(supplied, {
          kind: "revoke_all",
          code: "999999",
          session_id: "changed",
          extra: "changed",
        });
        expect(await f.render().submit("google", {})).toBeNull();
        expect(f.fetch).toHaveBeenCalledTimes(2);
      } finally {
        waiting.resolve(token());
      }
      expect(await operation).toEqual(body);
      const posted = f.fetch.mock.calls[2][1]!.body as URLSearchParams;
      expect(Object.fromEntries(posted)).toEqual({ ...original, csrf });
      expect(f.fetch).toHaveBeenCalledTimes(3);
      expect(f.render()).toMatchObject({ ready: command === "list", busy: false });
      // Mocked hooks/transport do not establish React scheduling or cross-tab serialization.
    },
  );

  it.each([
    { status: 409, body: { ok: false, state: "sign_in_used" }, conflict: true },
    { status: 503, body: { ok: false, state: "sign_in_used" }, conflict: false },
    { status: 409, body: { ok: false, state: "sign_in_used", extra: true }, conflict: false },
  ])(
    "keeps admission terminal and recognizes only a confirmed conflict: $status $conflict",
    async ({ status, body, conflict }) => {
      const f = await fixture();
      f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(body, status));
      expect(await f.render().submit("admit", {})).toBeNull();
      expect(f.render()).toMatchObject({ ready: false, sessionConflict: conflict });
      if (conflict) expect(f.render().message).toContain("Sign out and start again");
      expect(await f.render().submit("admit", {})).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(3);
    },
  );

  it.each([401, 403, 409, 429, 503])(
    "does not unlock an attempted mutation after HTTP %i",
    async (status) => {
      const f = await fixture();
      f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ ok: false }, status));
      expect(await f.render().submit("cancel", {})).toBeNull();
      expect(f.render()).toMatchObject({ ready: false, busy: false });
      if (status === 429) expect(f.render().message).toContain("Too many attempts");
      expect(await f.render().submit("cancel", {})).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(3);
    },
  );

  it.each([
    "lost",
    "wrong-command",
    "extra-field",
    "html",
    "invalid-json",
    "oversize",
    "invalid-utf8",
  ] as const)("treats %s POST replies as unknown and prevents a second POST", async (variant) => {
    const f = await fixture();
    f.fetch.mockResolvedValueOnce(token());
    if (variant === "lost") f.fetch.mockRejectedValueOnce(new Error("Synthetic lost reply"));
    else {
      const response =
        variant === "wrong-command"
          ? json({ ok: true, next: "/sessions" })
          : variant === "extra-field"
            ? json({ ok: true, next: "/mfa", access_token: "synthetic-only" })
            : variant === "html"
              ? new Response("<p>Not a protocol response</p>", {
                  headers: { "Content-Type": "text/html" },
                })
              : variant === "invalid-json"
                ? new Response("{", { headers: { "Content-Type": "application/json" } })
                : variant === "oversize"
                  ? json({ ok: true, next: "/mfa", padding: "x".repeat(65536) })
                  : new Response(new Uint8Array([0xff]), {
                      headers: { "Content-Type": "application/json" },
                    });
      f.fetch.mockResolvedValueOnce(response);
    }
    expect(
      await f
        .render()
        .submit("password", { email: "synthetic@example.invalid", password: "synthetic-only" }),
    ).toBeNull();
    expect(f.render()).toMatchObject({ ready: false, busy: false });
    expect(f.render().message).toContain("server may have completed");
    expect(await f.render().submit("password", {})).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(3);
  });

  it("unlocks a validated factor read without treating it as private admission", async () => {
    const f = await fixture();
    f.fetch
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ ok: true, factors: [{ id }] }));
    expect(await f.render().submit("factors", {})).toEqual({ ok: true, factors: [{ id }] });
    expect(f.render()).toMatchObject({ ready: true, busy: false });
    expect(f.render().message).toContain("enter the six-digit code");
    f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ ok: true, next: "/" }));
    expect(await f.render().submit("admit", { code: "012345", factor_id: id })).toEqual({
      ok: true,
      next: "/",
    });
    expect(f.render().ready).toBe(false);
  });

  it.each(["malformed", "rejected", "lost"] as const)(
    "keeps factor reads terminal after a %s reply",
    async (variant) => {
      const f = await fixture();
      f.fetch.mockResolvedValueOnce(token());
      if (variant === "lost")
        f.fetch.mockRejectedValueOnce(new Error("Synthetic lost factor reply"));
      else
        f.fetch.mockResolvedValueOnce(
          variant === "rejected"
            ? json({ ok: false }, 503)
            : json({ ok: true, factors: [{ id, secret: "synthetic-only" }] }),
        );
      expect(await f.render().submit("factors", {})).toBeNull();
      expect(f.render().ready).toBe(false);
      expect(await f.render().submit("factors", {})).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(3);
    },
  );

  it("unlocks only a validated list response, allowing a subsequent different operation", async () => {
    const f = await fixture();
    f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ ok: true, projection }));
    expect(await f.render().submit("list", { kind: "list" })).toEqual({ ok: true, projection });
    expect(f.render()).toMatchObject({ ready: true, busy: false });
    f.fetch.mockResolvedValueOnce(token()).mockResolvedValueOnce(json(acknowledged));
    expect(await f.render().submit("logout", { kind: "logout" })).toEqual(acknowledged);
    expect(f.render().ready).toBe(false);
  });

  it.each(["malformed", "rejected", "lost"] as const)(
    "does not unlock a list POST after a %s reply",
    async (variant) => {
      const f = await fixture();
      f.fetch.mockResolvedValueOnce(token());
      if (variant === "lost") f.fetch.mockRejectedValueOnce(new Error("Synthetic lost list reply"));
      else
        f.fetch.mockResolvedValueOnce(
          variant === "rejected"
            ? json({ ok: false }, 503)
            : json({ ok: true, projection: { ...projection, grants: ["all"] } }),
        );
      expect(await f.render().submit("list", { kind: "list" })).toBeNull();
      expect(f.render().ready).toBe(false);
      expect(f.render().message).toContain("This form is disabled");
      expect(await f.render().submit("logout", { kind: "logout" })).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(3);
    },
  );

  it("allows a new explicit attempt only when form preparation failed before any POST", async () => {
    const f = await fixture();
    f.fetch.mockRejectedValueOnce(new Error("Synthetic CSRF lookup failure"));
    expect(await f.render().submit("cancel", {})).toBeNull();
    expect(f.render()).toMatchObject({ ready: true, busy: false });
    expect(f.render().message).toContain("No operation was submitted");
    expect(f.fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
    f.fetch
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ ok: true, next: "/login", providerAcknowledged: true }));
    expect(await f.render().submit("cancel", {})).not.toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(4);
  });

  it("rejects unknown or mismatched commands without fetching or consuming the form", async () => {
    const f = await fixture();
    for (const [command, fields] of [
      ["__proto__", {}],
      ["toString", {}],
      ["logout", { kind: "revoke_all" }],
      ["cancel", { kind: "cancel" }],
    ] as const)
      expect(await f.render().submit(command as StaffClientCommand, fields)).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(f.render().ready).toBe(true);
  });

  it("blocks concurrent submissions while the first request is preparing its nonce", async () => {
    const f = await fixture();
    const waiting = deferred<Response>();
    f.fetch
      .mockReturnValueOnce(waiting.promise)
      .mockResolvedValueOnce(json({ ok: true, next: "/mfa" }));
    const operation = f
      .render()
      .submit("password", { email: "synthetic@example.invalid", password: "synthetic-only" });
    expect(f.render().busy).toBe(true);
    expect(await f.render().submit("google", {})).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(2);
    waiting.resolve(token());
    await operation;
    expect(f.render()).toMatchObject({ ready: false, busy: false });
    expect(f.fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps an explicitly simulated POST timeout terminal without retrying", async () => {
    const timeout = new AbortController();
    const timeouts = vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      return milliseconds === 45000 ? timeout.signal : new AbortController().signal;
    });
    const f = await fixture();
    const waiting = deferred<Response>();
    f.fetch.mockResolvedValueOnce(token()).mockImplementationOnce((_input, init) => {
      init!.signal!.addEventListener(
        "abort",
        () => waiting.reject(new Error("Synthetic timeout")),
        { once: true },
      );
      return waiting.promise;
    });
    const operation = f.render().submit("cancel", {});
    await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(3));
    expect(timeouts.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([
      10000, 10000, 45000,
    ]);
    expect(await f.render().submit("google", {})).toBeNull();
    timeout.abort();
    expect(await operation).toBeNull();
    expect(f.render()).toMatchObject({ ready: false, busy: false });
    expect(f.render().message).toContain("This form is disabled");
    expect(await f.render().submit("cancel", {})).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(3);
    // This simulates the abort signal, not real-clock or browser timeout behavior.
  });

  it.each(["fetch", "body"] as const)(
    "settles a simulated POST timeout with noncooperating %s and never reopens",
    async (stage) => {
      const timeout = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) =>
        milliseconds === 45000 ? timeout.signal : new AbortController().signal,
      );
      const f = await fixture();
      f.fetch.mockResolvedValueOnce(token());
      if (stage === "fetch") f.fetch.mockReturnValueOnce(new Promise<Response>(() => {}));
      else
        f.fetch.mockResolvedValueOnce(
          new Response(new ReadableStream<Uint8Array>(), {
            headers: { "content-type": "application/json" },
          }),
        );
      const operation = f.render().submit("cancel", {});
      await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(3));
      timeout.abort();
      expect(await operation).toBeNull();
      expect(f.render()).toMatchObject({ ready: false, busy: false });
      expect(await f.render().submit("cancel", {})).toBeNull();
      expect(f.fetch).toHaveBeenCalledTimes(3);
    },
  );

  it("does not POST when unmounted during nonce preparation, even if transport replies late", async () => {
    const f = await fixture();
    const waiting = deferred<Response>();
    f.fetch.mockReturnValueOnce(waiting.promise);
    const operation = f.render().submit("cancel", {});
    if (typeof f.cleanup === "function") f.cleanup();
    expect(f.render()).toMatchObject({ ready: false, busy: false });
    expect(f.render().message).toContain("previous request was interrupted");
    const state = [...hooks.states]; // Teardown clears presentation; late transport must not update it.
    expect(f.fetch.mock.calls[1][1]!.signal!.aborted).toBe(true);
    waiting.resolve(token());
    expect(await operation).toBeNull();
    expect(hooks.states).toEqual(state);
    expect(f.fetch.mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });

  it("aborts an unmounted POST transport without treating cancellation as rollback or permitting late state updates", async () => {
    const f = await fixture();
    const waiting = deferred<Response>();
    f.fetch.mockResolvedValueOnce(token()).mockImplementationOnce((_input, init) => {
      init!.signal!.addEventListener(
        "abort",
        () => waiting.reject(new Error("Synthetic transport cancellation")),
        { once: true },
      );
      return waiting.promise;
    });
    const operation = f.render().submit("cancel", {});
    await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(3));
    if (typeof f.cleanup === "function") f.cleanup();
    expect(f.render()).toMatchObject({ ready: false, busy: false });
    expect(f.render().message).toContain("previous request was interrupted");
    const state = [...hooks.states];
    expect(f.fetch.mock.calls[2][1]!.signal!.aborted).toBe(true);
    expect(await operation).toBeNull();
    expect(hooks.states).toEqual(state);
    expect(await f.render().submit("cancel", {})).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(3);
  });
});
