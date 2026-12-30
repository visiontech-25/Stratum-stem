import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import type { CookieOptions } from "@supabase/ssr";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";
import { RequestDenied } from "./request-security";
import { createStaffAuthRequest, staffCookieName } from "./staff-auth-request";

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
const configuration: StaffRuntimeConfiguration = {
  state: "enabled",
  appOrigin: "https://staff.example.invalid",
  supabaseUrl: "https://auth.example.invalid",
  publishableKey: "synthetic-publishable-only",
  csrfSecret: "s".repeat(43),
  secureCookies: true,
  databaseUrl: "postgresql://synthetic_runtime:synthetic_only@db.example.invalid/staff",
  databaseCa: "synthetic-unused-ca",
  databaseHostname: "db.example.invalid",
  rateLimitUrl: "https://synthetic.upstash.io",
  rateLimitToken: "synthetic-unused-rate-token",
};
const authName = staffCookieName(configuration, "auth");
const fetchReply = new Response(null, { status: 204 });
const transport = vi.fn<typeof fetch>();

function request(cookies: Cookie[] = [], config = configuration) {
  const headers = new Headers({ host: new URL(config.appOrigin).host });
  headers.set("cookie", cookies.map(({ name, value }) => `${name}=${value}`).join("; "));
  return new NextRequest(`${config.appOrigin}/auth/callback`, { headers });
}
function options(index = 0): AdapterOptions {
  // The synthetic SDK records adapter options; it does not run SDK Auth/storage code.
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

// Real request-local adapter, Next cookie serialization and Host checks; synthetic
// SDK/fetch only. Auth signatures, PKCE round trips, CDN behavior, provider
// revocation, browser propagation and physical cancellation are NOT established.
describe("private request-local SSR adapter (authored, NOT RUN)", () => {
  it("uses only the configured publishable client and explicitly opts into selected-flow redirects", () => {
    const auth = createStaffAuthRequest(request(), configuration);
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
  });

  it("rejects a mismatched Host before constructing any SDK client", () => {
    const input = request();
    input.headers.set("host", "other.example.invalid");
    expect(() => createStaffAuthRequest(input, configuration)).toThrow(RequestDenied);
    expect(sdk.create).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it("isolates Auth chunks and PKCE suffixes from public, private-handle and prefix-lookalike cookies", () => {
    createStaffAuthRequest(
      request([
        { name: authName, value: "synthetic-auth" },
        { name: `${authName}.0`, value: "synthetic-chunk" },
        { name: `${authName}-code-verifier`, value: "synthetic-verifier" },
        { name: "__Host-stratum-account-auth", value: "synthetic-public" },
        { name: staffCookieName(configuration, "session"), value: "synthetic-private" },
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

  it.each(["count", "bytes", "utf8", "duplicates"] as const)(
    "rejects excessive/ambiguous %s cookie input before the SDK",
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
            : [{ name: authName, value: kind === "utf8" ? "é".repeat(16385) : "x".repeat(32769) }];
      // Next's parsed-cookie view can normalize duplicates. This models the adapter
      // boundary only; it does not prove raw duplicate-header rejection at ingress.
      vi.spyOn(input.cookies, "getAll").mockReturnValue(cookies);
      expect(() => createStaffAuthRequest(input, configuration)).toThrow(
        expect.objectContaining({ status: 400 }),
      );
      expect(sdk.create).not.toHaveBeenCalled();
    },
  );

  it("accepts the inclusive count and UTF-8 byte limits", () => {
    const input = request();
    vi.spyOn(input.cookies, "getAll").mockReturnValue(
      Array.from({ length: 64 }, (_, index) => ({
        name: `${authName}.${index}`,
        value: index === 0 ? "é".repeat(16384) : "",
      })),
    );
    createStaffAuthRequest(input, configuration);
    expect(options().cookies.getAll()).toHaveLength(64);
  });

  it("keeps writes pending until finish and enforces host-only protected cookie options", () => {
    const auth = createStaffAuthRequest(request(), configuration);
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

  it("caps identity chunks to the admitted workspace without renewing shorter or deleted cookies", () => {
    const auth = createStaffAuthRequest(request(), configuration);
    const response = NextResponse.json({ ok: true });
    response.cookies.set(staffCookieName(configuration, "session"), "synthetic", { maxAge: 300 });
    write(options(), `${authName}.0`, "first", { maxAge: 600 });
    write(options(), `${authName}.1`, "second", { maxAge: 120 });
    write(options(), `${authName}.2`, "", { maxAge: 0 });
    write(options(), `${authName}-code-verifier`, "other", { maxAge: 600 });
    auth.finish(response);
    expect(response.cookies.get(`${authName}.0`)?.maxAge).toBe(300);
    expect(response.cookies.get(`${authName}.1`)?.maxAge).toBe(120);
    expect(response.cookies.get(`${authName}.2`)?.maxAge).toBe(0);
    expect(response.cookies.get(`${authName}-code-verifier`)?.maxAge).toBe(600);
  });

  it("rejects foreign SDK cookie writes rather than publishing sibling cookies", () => {
    const auth = createStaffAuthRequest(request(), configuration);
    expect(() => write(options(), "__Host-stratum-account-auth", "synthetic-foreign")).toThrow(
      RequestDenied,
    );
    expect(auth.finish(NextResponse.json({ ok: false })).cookies.getAll()).toEqual([]);
    expect(options().cookies.getAll()).toEqual([]);
  });

  it("rejects an entire mixed SDK batch without changing previously pending state or headers", () => {
    const auth = createStaffAuthRequest(
      request([{ name: authName, value: "synthetic-old" }]),
      configuration,
    );
    write(options(), `${authName}.0`, "synthetic-earlier");
    expect(() =>
      options().cookies.setAll(
        [
          { name: authName, value: "synthetic-rejected", options: {} },
          { name: "__Host-stratum-account-auth", value: "synthetic-foreign", options: {} },
        ],
        { "X-Synthetic-Rejected": "must-not-publish" },
      ),
    ).toThrow(RequestDenied);
    expect(options().cookies.getAll()).toEqual([
      { name: authName, value: "synthetic-old" },
      { name: `${authName}.0`, value: "synthetic-earlier" },
    ]);
    const response = auth.finish(NextResponse.json({ ok: false }));
    expect(response.cookies.getAll()).toEqual([
      expect.objectContaining({ name: `${authName}.0`, value: "synthetic-earlier" }),
      expect.objectContaining({
        name: staffCookieName(configuration, "idle"),
        value: expect.stringMatching(/^\d{13}\.[\w-]{43}$/),
        httpOnly: true,
        secure: true,
        path: "/",
        sameSite: "lax",
        maxAge: 900,
      }),
    ]);
    expect(response.headers.get("X-Synthetic-Rejected")).toBeNull();
  });

  it("clears incoming and pending Auth/PKCE cookies without clearing unrelated private cookies", () => {
    const auth = createStaffAuthRequest(
      request([{ name: authName, value: "synthetic-old" }]),
      configuration,
    );
    write(options(), `${authName}-code-verifier`, "synthetic-pending");
    write(options(), `${authName}.1`, "synthetic-pending-chunk");
    auth.clearAuthCookies();
    expect(options().cookies.getAll()).toEqual([]);
    const response = NextResponse.json({ ok: false });
    response.cookies.set(staffCookieName(configuration, "session"), "synthetic-handle");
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
    expect(response.cookies.get(staffCookieName(configuration, "session"))?.value).toBe(
      "synthetic-handle",
    );
  });

  it("removes expired pending chunks from the SDK view while retaining their deletion for finish", () => {
    const auth = createStaffAuthRequest(
      request([{ name: authName, value: "synthetic-old" }]),
      configuration,
    );
    write(options(), authName, "", { maxAge: 0 });
    expect(options().cookies.getAll()).toEqual([]);
    expect(auth.finish(NextResponse.json({ ok: true })).cookies.get(authName)?.maxAge).toBe(0);
  });

  it("keeps independent jars, pending writes and cache headers across separate requests", () => {
    const first = createStaffAuthRequest(
      request([{ name: authName, value: "synthetic-one" }]),
      configuration,
    );
    const second = createStaffAuthRequest(
      request([{ name: authName, value: "synthetic-two" }]),
      configuration,
    );
    options(0).cookies.setAll([{ name: authName, value: "synthetic-updated", options: {} }], {
      "X-Synthetic-Adapter": "first",
    });
    expect(options(1).cookies.getAll()).toEqual([{ name: authName, value: "synthetic-two" }]);
    const secondReply = second.finish(NextResponse.json({ ok: true }));
    expect(secondReply.cookies.getAll()).toEqual([]);
    expect(secondReply.headers.get("X-Synthetic-Adapter")).toBeNull();
    expect(first.finish(NextResponse.json({ ok: true })).cookies.get(authName)?.value).toBe(
      "synthetic-updated",
    );
  });

  it("restores no-store/security headers even when SDK cache headers or the response disagree", () => {
    const auth = createStaffAuthRequest(request(), configuration);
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

  it("derives insecure loopback cookie naming only from the supplied reviewed configuration", () => {
    const local = { ...configuration, appOrigin: "http://127.0.0.1:3001", secureCookies: false };
    const auth = createStaffAuthRequest(request([], local), local);
    expect(options().cookieOptions).toEqual({
      name: "stratum-auth",
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "lax",
    });
    write(options(), "stratum-auth", "synthetic-local");
    expect(auth.finish(NextResponse.json({ ok: true })).cookies.get("stratum-auth")?.secure).toBe(
      false,
    );
  });

  it("preserves request options but forces no-store, redirect denial and an eight-second signal", async () => {
    createStaffAuthRequest(request(), configuration);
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
    const combined = transport.mock.calls[0][1]?.signal;
    expect(combined?.aborted).toBe(false);
    timeout.abort();
    expect(combined?.aborted).toBe(true);
  });

  it.each(["caller", "deadline"] as const)(
    "keeps %s cancellation active in the combined signal",
    async (source) => {
      createStaffAuthRequest(request(), configuration);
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

  it.each(["request", "override"] as const)(
    "preserves cancellation from a Request with %s signal selection",
    async (source) => {
      createStaffAuthRequest(request(), configuration);
      const embedded = new AbortController();
      const override = new AbortController();
      const timeout = new AbortController();
      vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
      const input = new Request(`${configuration.supabaseUrl}/auth/v1/user`, {
        signal: embedded.signal,
      });
      await options().global.fetch(
        input,
        source === "override" ? { signal: override.signal } : undefined,
      );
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

  it("rejects an already-aborted caller before invoking provider transport", async () => {
    createStaffAuthRequest(request(), configuration);
    const caller = new AbortController();
    const timeout = new AbortController();
    const reason = new Error("Synthetic prior cancellation");
    caller.abort(reason);
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    await expect(
      options().global.fetch(`${configuration.supabaseUrl}/auth/v1/user`, {
        signal: caller.signal,
      }),
    ).rejects.toMatchObject({ name: "RequestDenied", status: 401 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not retry a rejected provider transport", async () => {
    createStaffAuthRequest(request(), configuration);
    transport.mockRejectedValueOnce(new Error("Synthetic transport loss"));
    await expect(
      options().global.fetch(`${configuration.supabaseUrl}/auth/v1/token`),
    ).rejects.toThrow("Synthetic transport loss");
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
