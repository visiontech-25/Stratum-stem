import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { CookieOptions } from "@supabase/ssr";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { AccountRequestDenied } from "./account-request-security";
import { accountCookieName, createAccountAuthRequest } from "./account-auth-request";

vi.mock("server-only", () => ({}));
const sdk = vi.hoisted(() => ({
  create: vi.fn<(url: string, key: string, options: unknown) => { synthetic: boolean }>(() => ({
    synthetic: true,
  })),
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: sdk.create }));

type Cookie = { name: string; value: string };
type AdapterOptions = {
  cookieOptions: CookieOptions & { name: string };
  auth: { experimental: { appendPkceFlowIdToRedirects: boolean } };
  cookies: {
    getAll: () => Cookie[];
    setAll: (
      cookies: (Cookie & { options: CookieOptions })[],
      headers: Record<string, string>,
    ) => void;
  };
  global: { fetch: typeof fetch };
};
const configuration: AccountRuntimeConfiguration = {
  state: "enabled",
  appOrigin: "https://account.example.invalid",
  supabaseUrl: "https://auth.example.invalid",
  publishableKey: "synthetic-publishable-only",
  csrfSecret: "s".repeat(43),
  secureCookies: true,
  rateLimitUrl: "https://synthetic.upstash.io",
  rateLimitToken: "synthetic-unused-rate-token",
  abuseNamespace: "synthetic-account",
  networkHeader: "x-real-ip",
  turnstileSecret: "synthetic-unused-turnstile-secret",
  turnstileSiteKey: "synthetic-unused-site-key",
};
const authName = accountCookieName(configuration, "auth");
const fetchReply = new Response(null, { status: 204 });
const transport = vi.fn<typeof fetch>();

function request(cookies: Cookie[] = [], config = configuration) {
  const headers = new Headers({ host: new URL(config.appOrigin).host });
  headers.set("cookie", cookies.map(({ name, value }) => `${name}=${value}`).join("; "));
  return new NextRequest(`${config.appOrigin}/auth/callback`, { headers });
}
function options(index = 0): AdapterOptions {
  // This seam records options; it does not execute SDK Auth, refresh or storage.
  return sdk.create.mock.calls[index][2] as AdapterOptions;
}
function write(adapter: AdapterOptions, name: string, value: string, supplied: CookieOptions = {}) {
  adapter.cookies.setAll([{ name, value, options: supplied }], {});
}

beforeEach(() => {
  sdk.create.mockClear();
  transport.mockReset().mockResolvedValue(fetchReply);
  vi.stubGlobal("fetch", transport);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Real app-local adapter, Next cookie APIs and Host boundary; synthetic SDK/fetch.
// These definitions establish no hosted identity, PKCE, revocation, browser/CDN
// propagation, raw-ingress duplicate rejection or physical cancellation evidence.
describe("public request-local SSR adapter (authored, NOT RUN)", () => {
  it("uses the public publishable client and retains explicit selected-flow redirects", () => {
    const auth = createAccountAuthRequest(request(), configuration);
    expect(sdk.create).toHaveBeenCalledExactlyOnceWith(
      configuration.supabaseUrl,
      configuration.publishableKey,
      expect.any(Object),
    );
    expect(auth.configuration).toBe(configuration);
    expect(options().auth).toEqual({ experimental: { appendPkceFlowIdToRedirects: true } });
    expect(options().cookieOptions).toEqual({
      name: authName,
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    });
    expect(options().cookieOptions).not.toHaveProperty("domain");
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(["host", "origin"] as const)("denies a mismatched %s before SDK construction", (kind) => {
    const input =
      kind === "origin"
        ? new NextRequest("https://other.example.invalid/auth/callback", {
            headers: { host: new URL(configuration.appOrigin).host },
          })
        : request();
    if (kind === "host") input.headers.set("host", "other.example.invalid");
    expect(() => createAccountAuthRequest(input, configuration)).toThrow(AccountRequestDenied);
    expect(sdk.create).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it("isolates public Auth chunks/PKCE from private, binding, CSRF and lookalike cookies", () => {
    createAccountAuthRequest(
      request([
        { name: authName, value: "synthetic-auth" },
        { name: `${authName}.0`, value: "synthetic-chunk" },
        { name: `${authName}-code-verifier`, value: "synthetic-verifier" },
        { name: "__Host-stratum-auth", value: "synthetic-private-auth" },
        { name: "__Host-stratum-session", value: "synthetic-private-handle" },
        { name: accountCookieName(configuration, "binding"), value: "synthetic-binding" },
        { name: accountCookieName(configuration, "csrf"), value: "synthetic-csrf" },
        { name: `${authName}entic`, value: "synthetic-lookalike" },
      ]),
      configuration,
    );
    expect(options().cookies.getAll()).toEqual([
      { name: authName, value: "synthetic-auth" },
      { name: `${authName}.0`, value: "synthetic-chunk" },
      { name: `${authName}-code-verifier`, value: "synthetic-verifier" },
    ]);
  });

  it.each(["count", "bytes", "utf8", "aggregate", "duplicates"] as const)(
    "bounds accepted %s input before constructing the SDK",
    (kind) => {
      const input = request();
      const cookies =
        kind === "count"
          ? Array.from({ length: 65 }, (_, index) => ({ name: `${authName}.${index}`, value: "x" }))
          : kind === "duplicates"
            ? [
                { name: authName, value: "one" },
                { name: authName, value: "two" },
              ]
            : kind === "aggregate"
              ? [
                  { name: `${authName}.0`, value: "é".repeat(8192) },
                  { name: `${authName}.1`, value: "é".repeat(8193) },
                ]
              : [
                  {
                    name: authName,
                    value: kind === "utf8" ? "é".repeat(16385) : "x".repeat(32769),
                  },
                ];
      // Next can normalize raw duplicate names. This exercises only its parsed view.
      vi.spyOn(input.cookies, "getAll").mockReturnValue(cookies);
      expect(() => createAccountAuthRequest(input, configuration)).toThrow(
        expect.objectContaining({ status: 400 }),
      );
      expect(sdk.create).not.toHaveBeenCalled();
    },
  );

  it("accepts inclusive count/aggregate UTF-8 limits without charging unrelated cookies", () => {
    const input = request();
    vi.spyOn(input.cookies, "getAll").mockReturnValue([
      ...Array.from({ length: 64 }, (_, index) => ({
        name: `${authName}.${index}`,
        value: index < 2 ? "é".repeat(8192) : "",
      })),
      { name: "__Host-stratum-auth", value: "x".repeat(32769) },
    ]);
    createAccountAuthRequest(input, configuration);
    expect(options().cookies.getAll()).toHaveLength(64);
  });

  it.each([
    { kind: "empty", cookies: [], present: false },
    {
      kind: "PKCE-only",
      cookies: [{ name: `${authName}-code-verifier`, value: "synthetic-verifier" }],
      present: false,
    },
    {
      kind: "foreign",
      cookies: [{ name: "__Host-stratum-auth", value: "synthetic-private" }],
      present: false,
    },
    { kind: "base", cookies: [{ name: authName, value: "synthetic-untrusted" }], present: true },
    {
      kind: "chunk",
      cookies: [{ name: `${authName}.0`, value: "synthetic-untrusted" }],
      present: true,
    },
  ])("reports $kind cookie presence without treating it as identity", ({ cookies, present }) => {
    const auth = createAccountAuthRequest(request(cookies), configuration);
    expect(auth.hasSessionCookies).toBe(present);
    expect(transport).not.toHaveBeenCalled();
  });

  it("keeps the incoming-session presence snapshot despite local SDK writes and clearing", () => {
    const fresh = createAccountAuthRequest(request(), configuration);
    write(options(0), authName, "synthetic-new");
    expect(fresh.hasSessionCookies).toBe(false);
    const existing = createAccountAuthRequest(
      request([{ name: authName, value: "synthetic-old" }]),
      configuration,
    );
    existing.clearAuthCookies();
    expect(existing.hasSessionCookies).toBe(true);
    expect(options(1).cookies.getAll()).toEqual([]);
  });

  it("stages cookies until finish and overrides SDK Domain/protected options", () => {
    const auth = createAccountAuthRequest(request(), configuration);
    const response = NextResponse.json({ ok: true });
    write(options(), `${authName}.0`, "synthetic-new", {
      domain: ".example.invalid",
      path: "/unsafe",
      httpOnly: false,
      secure: false,
      sameSite: "none",
      maxAge: 600,
    });
    expect(response.cookies.getAll()).toEqual([]);
    expect(options().cookies.getAll()).toEqual([{ name: `${authName}.0`, value: "synthetic-new" }]);
    expect(auth.finish(response)).toBe(response);
    expect(response.cookies.get(`${authName}.0`)).toEqual(
      expect.objectContaining({
        value: "synthetic-new",
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge: 600,
      }),
    );
    expect(response.cookies.get(`${authName}.0`)).not.toHaveProperty("domain");
  });

  it("denies foreign SDK writes without publishing private cookies", () => {
    const auth = createAccountAuthRequest(request(), configuration);
    expect(() => write(options(), "__Host-stratum-auth", "synthetic-foreign")).toThrow(
      AccountRequestDenied,
    );
    expect(options().cookies.getAll()).toEqual([]);
    expect(auth.finish(NextResponse.json({ ok: false })).cookies.getAll()).toEqual([]);
  });

  it.each(["replacement", "deletion"] as const)(
    "rejects a mixed batch before %s, new writes or headers can alter prior state",
    (kind) => {
      const auth = createAccountAuthRequest(
        request([{ name: authName, value: "synthetic-old" }]),
        configuration,
      );
      options().cookies.setAll(
        [{ name: `${authName}.0`, value: "synthetic-earlier", options: {} }],
        { "X-Synthetic-Prior": "retained" },
      );
      expect(() =>
        options().cookies.setAll(
          [
            {
              name: authName,
              value: kind === "deletion" ? "" : "synthetic-rejected",
              options: kind === "deletion" ? { maxAge: 0 } : {},
            },
            { name: `${authName}.1`, value: "synthetic-rejected-chunk", options: {} },
            { name: "__Host-stratum-auth", value: "synthetic-foreign", options: {} },
          ],
          { "X-Synthetic-Prior": "rejected", "X-Synthetic-Rejected": "must-not-publish" },
        ),
      ).toThrow(AccountRequestDenied);
      expect(options().cookies.getAll()).toEqual([
        { name: authName, value: "synthetic-old" },
        { name: `${authName}.0`, value: "synthetic-earlier" },
      ]);
      const response = auth.finish(NextResponse.json({ ok: false }));
      expect(response.cookies.getAll()).toEqual([
        expect.objectContaining({ name: `${authName}.0`, value: "synthetic-earlier" }),
        expect.objectContaining({
          name: accountCookieName(configuration, "idle"),
          value: expect.stringMatching(/^\d{13}\.[\w-]{43}$/),
          httpOnly: true,
          secure: true,
          path: "/",
          sameSite: "lax",
          maxAge: 900,
        }),
      ]);
      expect(response.headers.get("X-Synthetic-Prior")).toBe("retained");
      expect(response.headers.get("X-Synthetic-Rejected")).toBeNull();
    },
  );

  it("clears incoming and pending Auth/PKCE without clearing other public/private cookies", () => {
    const auth = createAccountAuthRequest(
      request([{ name: authName, value: "synthetic-old" }]),
      configuration,
    );
    write(options(), `${authName}-code-verifier`, "synthetic-pending");
    write(options(), `${authName}.1`, "synthetic-chunk");
    auth.clearAuthCookies();
    expect(options().cookies.getAll()).toEqual([]);
    const response = NextResponse.json({ ok: false });
    response.cookies.set(accountCookieName(configuration, "binding"), "synthetic-binding");
    response.cookies.set("__Host-stratum-session", "synthetic-private");
    auth.finish(response);
    for (const name of [authName, `${authName}-code-verifier`, `${authName}.1`])
      expect(response.cookies.get(name)).toEqual(
        expect.objectContaining({
          value: "",
          maxAge: 0,
          path: "/",
          httpOnly: true,
          secure: true,
          sameSite: "lax",
        }),
      );
    expect(response.cookies.get(accountCookieName(configuration, "binding"))?.value).toBe(
      "synthetic-binding",
    );
    expect(response.cookies.get("__Host-stratum-session")?.value).toBe("synthetic-private");
  });

  it("removes an expired chunk from the SDK jar but publishes its deletion only on finish", () => {
    const auth = createAccountAuthRequest(
      request([{ name: `${authName}.0`, value: "synthetic-old" }]),
      configuration,
    );
    write(options(), `${authName}.0`, "", { maxAge: 0 });
    expect(options().cookies.getAll()).toEqual([]);
    expect(auth.finish(NextResponse.json({ ok: true })).cookies.get(`${authName}.0`)?.maxAge).toBe(
      0,
    );
  });

  it("keeps jars, pending writes and headers independent across requests", () => {
    const first = createAccountAuthRequest(
      request([{ name: authName, value: "synthetic-one" }]),
      configuration,
    );
    const second = createAccountAuthRequest(
      request([{ name: authName, value: "synthetic-two" }]),
      configuration,
    );
    options(0).cookies.setAll([{ name: authName, value: "synthetic-updated", options: {} }], {
      "X-Synthetic-Adapter": "first",
    });
    expect(options(1).cookies.getAll()).toEqual([{ name: authName, value: "synthetic-two" }]);
    const reply = second.finish(NextResponse.json({ ok: true }));
    expect(reply.cookies.getAll()).toEqual([]);
    expect(reply.headers.get("X-Synthetic-Adapter")).toBeNull();
    expect(first.finish(NextResponse.json({ ok: true })).cookies.get(authName)?.value).toBe(
      "synthetic-updated",
    );
  });

  it("restores no-store/security headers despite conflicting response and SDK headers", () => {
    const auth = createAccountAuthRequest(request(), configuration);
    options().cookies.setAll([], {
      "Cache-Control": "public, max-age=3600",
      Expires: "later",
      Pragma: "cache",
    });
    const response = auth.finish(
      NextResponse.json({ ok: true }, { headers: { "CDN-Cache-Control": "public" } }),
    );
    expect(response.headers.get("Cache-Control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    for (const name of ["CDN-Cache-Control", "Netlify-CDN-Cache-Control"])
      expect(response.headers.get(name)).toBe("no-store");
    expect(response.headers.get("Expires")).toBe("0");
    expect(response.headers.get("Pragma")).toBe("no-cache");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow, noarchive");
  });

  it("uses app-local insecure loopback naming only from the supplied configuration", () => {
    const local = { ...configuration, appOrigin: "http://127.0.0.1:3000", secureCookies: false };
    const auth = createAccountAuthRequest(request([], local), local);
    expect(options().cookieOptions).toEqual({
      name: "stratum-account-auth",
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "lax",
    });
    write(options(), "stratum-account-auth", "synthetic-local");
    expect(
      auth.finish(NextResponse.json({ ok: true })).cookies.get("stratum-account-auth")?.secure,
    ).toBe(false);
  });

  it("preserves provider options but forces no-store, redirect-error and one eight-second deadline", async () => {
    createAccountAuthRequest(request(), configuration);
    const timeout = new AbortController();
    const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    await expect(
      options().global.fetch(`${configuration.supabaseUrl}/auth/v1/token`, {
        method: "POST",
        body: "synthetic-body",
        headers: { "X-Synthetic": "yes" },
        cache: "force-cache",
        redirect: "follow",
      }),
    ).resolves.toBe(fetchReply);
    expect(deadline).toHaveBeenCalledExactlyOnceWith(8000);
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      `${configuration.supabaseUrl}/auth/v1/token`,
      expect.objectContaining({
        method: "POST",
        body: "synthetic-body",
        headers: { "X-Synthetic": "yes" },
        cache: "no-store",
        redirect: "error",
        signal: expect.any(AbortSignal),
      }),
    );
    const signal = transport.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    timeout.abort();
    expect(signal?.aborted).toBe(true);
  });

  it.each(["caller", "deadline"] as const)(
    "retains %s cancellation in the composite provider signal",
    async (source) => {
      createAccountAuthRequest(request(), configuration);
      const caller = new AbortController();
      const timeout = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
      await options().global.fetch(`${configuration.supabaseUrl}/auth/v1/user`, {
        signal: caller.signal,
      });
      const signal = transport.mock.calls[0][1]?.signal;
      expect(signal?.aborted).toBe(false);
      const reason = new Error(`Synthetic ${source} cancellation`);
      (source === "caller" ? caller : timeout).abort(reason);
      expect(signal?.aborted).toBe(true);
      expect(signal?.reason).toBe(reason);
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["request", "override", "null", "undefined"] as const)(
    "preserves Request cancellation with %s init signal selection",
    async (source) => {
      createAccountAuthRequest(request(), configuration);
      const embedded = new AbortController();
      const override = new AbortController();
      const timeout = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
      const input = new Request(`${configuration.supabaseUrl}/auth/v1/user`, {
        signal: embedded.signal,
      });
      const init =
        source === "request"
          ? undefined
          : {
              signal:
                source === "override" ? override.signal : source === "null" ? null : undefined,
            };
      await options().global.fetch(input, init);
      const signal = transport.mock.calls[0][1]?.signal;
      expect(signal?.aborted).toBe(false);
      if (source === "override") {
        embedded.abort(new Error("Synthetic overridden cancellation"));
        expect(signal?.aborted).toBe(false);
      }
      const reason = new Error("Synthetic selected Request cancellation");
      (source === "override" ? override : embedded).abort(reason);
      expect(signal?.aborted).toBe(true);
      expect(signal?.reason).toBe(reason);
      expect(transport.mock.calls[0][0]).toBe(input);
    },
  );

  it("rejects an already-aborted caller before provider dispatch", async () => {
    createAccountAuthRequest(request(), configuration);
    const caller = new AbortController();
    const timeout = new AbortController();
    const reason = new Error("Synthetic prior cancellation");
    caller.abort(reason);
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    await expect(
      options().global.fetch(`${configuration.supabaseUrl}/auth/v1/user`, {
        signal: caller.signal,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not retry a rejected provider fetch", async () => {
    createAccountAuthRequest(request(), configuration);
    transport.mockRejectedValueOnce(new Error("Synthetic provider transport loss"));
    await expect(
      options().global.fetch(`${configuration.supabaseUrl}/auth/v1/token`),
    ).rejects.toThrow("Synthetic provider transport loss");
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
