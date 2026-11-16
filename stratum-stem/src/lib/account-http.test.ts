import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";
import { AccountRequestDenied, newAccountCsrf, validAccountCsrf } from "./account-request-security";
import { accountCookieName } from "./account-auth-request";
import {
  accountCsrf,
  accountDenial,
  accountMethodNotAllowed,
  accountPostContext,
} from "./account-http";

vi.mock("server-only", () => ({}));
const seams = vi.hoisted(() => ({
  configuration: vi.fn<() => unknown>(),
  sdk: vi.fn<(url: string, key: string, options: unknown) => { synthetic: boolean }>(() => ({
    synthetic: true,
  })),
}));
vi.mock("./account-runtime-configuration", () => ({
  readAccountRuntimeConfiguration: seams.configuration,
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: seams.sdk }));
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
const token = newAccountCsrf(configuration.csrfSecret);
const transport = vi.fn<typeof fetch>();
function request(
  body: string | ReadableStream<Uint8Array> = `csrf=${token}&email=synthetic%40example.invalid`,
  patch: HeadersInit = {},
  signal?: AbortSignal,
) {
  const headers = new Headers({
    host: "account.example.invalid",
    origin: configuration.appOrigin,
    "sec-fetch-site": "same-origin",
    "content-type": "application/x-www-form-urlencoded",
    "x-real-ip": "192.0.2.1",
    cookie: `${accountCookieName(configuration, "csrf")}=${token}`,
  });
  new Headers(patch).forEach((value, name) => headers.set(name, value));
  return new NextRequest(`${configuration.appOrigin}/api/account/password`, {
    method: "POST",
    headers,
    body,
    signal,
    duplex: "half",
  });
}
function noProvider() {
  expect(seams.sdk).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
}
async function rejected(work: Promise<unknown>, status: number) {
  await expect(work).rejects.toMatchObject({ name: "AccountRequestDenied", status });
  noProvider();
}
function boundaryRequest(
  method = "GET",
  patch: HeadersInit = {},
  url = `${configuration.appOrigin}/api/account/csrf`,
) {
  const headers = new Headers({ host: "account.example.invalid", "sec-fetch-site": "same-origin" });
  new Headers(patch).forEach((value, name) => headers.set(name, value));
  // GET/HEAD fixtures have no body; method rejection must not acquire one.
  return new NextRequest(url, { method, headers });
}
function protectedResponse(response: Response) {
  expect(response.headers.get("cache-control")).toBe(
    "private, no-cache, no-store, must-revalidate, max-age=0",
  );
  expect(response.headers.get("cdn-cache-control")).toBe("no-store");
  expect(response.headers.get("netlify-cdn-cache-control")).toBe("no-store");
  expect(response.headers.get("expires")).toBe("0");
  expect(response.headers.get("pragma")).toBe("no-cache");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  expect(response.headers.has("access-control-allow-origin")).toBe(false);
  expect(response.headers.has("location")).toBe(false);
}
async function fixedBoundaryDenial(response: Response, status: number, head = false) {
  expect(response.status).toBe(status);
  protectedResponse(response);
  expect(response.headers.has("set-cookie")).toBe(false);
  if (head) {
    expect(response.body).toBeNull();
    expect(await response.text()).toBe("");
  } else
    expect(await response.json()).toEqual({
      error:
        status === 503
          ? "Account access is unavailable."
          : "This account request could not be accepted.",
    });
  noProvider();
}
beforeEach(() => {
  seams.configuration.mockReset().mockReturnValue(configuration);
  seams.sdk.mockClear();
  transport.mockReset();
  vi.stubGlobal("fetch", transport);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Real Next requests/responses, signing and cookie serialization; synthetic
// configuration/SDK/fetch only. These definitions are authored, NOT RUN, not
// browser/CDN cookie delivery, route dispatch, CAPTCHA or provider/store evidence.
describe("public CSRF preparation boundaries (authored, NOT RUN)", () => {
  it.each([null, "same-origin", "none"])(
    "prepares only a protected signed nonce for allowed fetch-site %s",
    async (site) => {
      const supplied = boundaryRequest();
      if (site === null) supplied.headers.delete("sec-fetch-site");
      else supplied.headers.set("sec-fetch-site", site);
      const response = await accountCsrf(supplied);
      expect(response.status).toBe(200);
      protectedResponse(response);
      const body = await response.json();
      expect(Object.keys(body).sort()).toEqual(["captchaBinding", "captchaSiteKey", "csrf"]);
      expect(validAccountCsrf(body.csrf, configuration.csrfSecret)).toBe(true);
      expect(body.captchaSiteKey).toBe(configuration.turnstileSiteKey);
      expect(body.captchaBinding).toBe(
        createHmac("sha256", configuration.csrfSecret)
          .update(`stratum-account-captcha-v1:${body.csrf}`)
          .digest("hex"),
      );
      const name = accountCookieName(configuration, "csrf");
      expect(response.cookies.getAll()).toHaveLength(1);
      expect(response.cookies.get(name)).toMatchObject({
        name,
        value: body.csrf,
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge: 600,
      });
      const serialized = response.headers.get("set-cookie")!;
      expect(serialized).toContain(`__Host-stratum-account-csrf=${body.csrf}`);
      expect(serialized).toContain("Path=/");
      expect(serialized).toContain("Max-Age=600");
      expect(serialized).toContain("HttpOnly");
      expect(serialized).toContain("Secure");
      expect(serialized.toLowerCase()).toContain("samesite=lax");
      expect(serialized.toLowerCase()).not.toContain("domain=");
      expect(response.headers.has("allow")).toBe(false);
      noProvider();
    },
  );

  it("reuses a valid signed nonce without parsing, refreshing or expiring unrelated Auth/flow cookies", async () => {
    const name = accountCookieName(configuration, "csrf");
    const response = await accountCsrf(
      boundaryRequest("GET", {
        cookie: `${name}=${token}; __Host-stratum-account-auth=synthetic-unverified; __Host-stratum-account-binding=synthetic-unverified; other=untouched`,
      }),
    );
    expect(response.status).toBe(200);
    protectedResponse(response);
    expect(await response.json()).toEqual({
      csrf: token,
      captchaSiteKey: configuration.turnstileSiteKey,
      captchaBinding: createHmac("sha256", configuration.csrfSecret)
        .update(`stratum-account-captcha-v1:${token}`)
        .digest("hex"),
    });
    expect(response.cookies.getAll()).toHaveLength(1);
    expect(response.cookies.get(name)?.value).toBe(token);
    noProvider();
    // Reuse is not cross-tab serialization, identity validation or nonce consumption.
  });

  it.each([
    "",
    "synthetic-invalid",
    newAccountCsrf("different-synthetic-secret"),
    `${token.slice(0, 44)}${"A".repeat(43)}`,
  ])("replaces missing or invalid cookie %s without Auth construction", async (existing) => {
    const name = accountCookieName(configuration, "csrf");
    const response = await accountCsrf(
      boundaryRequest("GET", existing ? { cookie: `${name}=${existing}` } : {}),
    );
    expect(response.status).toBe(200);
    protectedResponse(response);
    const body = await response.json();
    expect(validAccountCsrf(body.csrf, configuration.csrfSecret)).toBe(true);
    expect(body.csrf).not.toBe(existing);
    expect(body.captchaBinding).toBe(
      createHmac("sha256", configuration.csrfSecret)
        .update(`stratum-account-captcha-v1:${body.csrf}`)
        .digest("hex"),
    );
    expect(response.cookies.getAll()).toHaveLength(1);
    expect(response.cookies.get(name)?.value).toBe(body.csrf);
    noProvider();
  });

  it.each(["POST", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"])(
    "denies direct preparation with %s before cookie lookup",
    async (method) => {
      const supplied = boundaryRequest(method);
      const lookup = vi.spyOn(supplied.cookies, "get");
      const response = await accountCsrf(supplied);
      await fixedBoundaryDenial(response, 403);
      expect(response.headers.has("allow")).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
      // Exported route HEAD uses accountMethodNotAllowed, not this GET helper.
    },
  );

  it.each(["same-site", "cross-site", "", "synthetic-unknown"])(
    "denies fetch-site %s before cookie lookup",
    async (site) => {
      const supplied = boundaryRequest("GET", { "sec-fetch-site": site });
      const lookup = vi.spyOn(supplied.cookies, "get");
      const response = await accountCsrf(supplied);
      await fixedBoundaryDenial(response, 403);
      expect(response.headers.has("allow")).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it.each<{ url: string; headers: Record<string, string> }>([
    {
      url: `${configuration.appOrigin}/api/account/csrf`,
      headers: { host: "other.example.invalid", "x-forwarded-host": "account.example.invalid" },
    },
    {
      url: "https://other.example.invalid/api/account/csrf",
      headers: { host: "account.example.invalid" },
    },
    {
      url: "http://account.example.invalid/api/account/csrf",
      headers: { host: "account.example.invalid" },
    },
  ])(
    "denies mismatched raw Host or URL origin before cookie lookup: %j",
    async ({ url, headers }) => {
      const supplied = boundaryRequest("GET", headers, url);
      const lookup = vi.spyOn(supplied.cookies, "get");
      const response = await accountCsrf(supplied);
      await fixedBoundaryDenial(response, 403);
      expect(response.headers.has("allow")).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it.each(["disabled", "invalid"])(
    "prioritizes %s configuration over hostile method/Host/site without cookie lookup",
    async (state) => {
      seams.configuration.mockReturnValue({ state });
      const supplied = boundaryRequest("POST", {
        host: "other.example.invalid",
        "sec-fetch-site": "cross-site",
      });
      const headers = vi.spyOn(supplied.headers, "get");
      const lookup = vi.spyOn(supplied.cookies, "get");
      const response = await accountCsrf(supplied);
      await fixedBoundaryDenial(response, 503);
      expect(response.headers.has("allow")).toBe(false);
      expect(headers).not.toHaveBeenCalled();
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it("contains a configuration-reader exception without private details or state preparation", async () => {
    seams.configuration.mockImplementation(() => {
      throw new Error("Synthetic private configuration details");
    });
    const supplied = boundaryRequest();
    const lookup = vi.spyOn(supplied.cookies, "get");
    const response = await accountCsrf(supplied);
    await fixedBoundaryDenial(response, 503);
    expect(response.headers.has("allow")).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe("public explicit method rejection (authored, NOT RUN)", () => {
  const methods = ["HEAD", "OPTIONS", "PUT"] as const;
  it.each(
    ["GET", "POST", "GET, POST"].flatMap((allow) => methods.map((method) => ({ allow, method }))),
  )(
    "preserves exact Allow and security headers without preparation: $method / $allow",
    async ({ allow, method }) => {
      const supplied = boundaryRequest(method, {
        cookie: `${accountCookieName(configuration, "csrf")}=${token}`,
      });
      const lookup = vi.spyOn(supplied.cookies, "get");
      const response = await accountMethodNotAllowed(supplied, allow);
      await fixedBoundaryDenial(response, 405, method === "HEAD");
      expect(response.headers.get("allow")).toBe(allow);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  const failures = ["disabled", "configuration-exception", "host", "url-origin"] as const;
  it.each(
    failures.flatMap((failure) =>
      (["HEAD", "OPTIONS"] as const).map((method) => ({ failure, method })),
    ),
  )(
    "retains earlier $failure denial for $method without Allow, cookie or provider work",
    async ({ failure, method }) => {
      if (failure === "disabled") seams.configuration.mockReturnValue({ state: "disabled" });
      if (failure === "configuration-exception")
        seams.configuration.mockImplementation(() => {
          throw new Error("Synthetic private configuration details");
        });
      const supplied = boundaryRequest(
        method,
        {
          host: failure === "host" ? "other.example.invalid" : "account.example.invalid",
          "x-forwarded-host": "account.example.invalid",
        },
        failure === "url-origin"
          ? "https://other.example.invalid/api/account/csrf"
          : `${configuration.appOrigin}/api/account/csrf`,
      );
      const lookup = vi.spyOn(supplied.cookies, "get");
      const response = await accountMethodNotAllowed(supplied, "GET, POST");
      await fixedBoundaryDenial(
        response,
        failure === "disabled" || failure === "configuration-exception" ? 503 : 403,
        method === "HEAD",
      );
      expect(response.headers.has("allow")).toBe(false);
      expect(lookup).not.toHaveBeenCalled();
    },
  );
});

// Real HTTP preflight, Host/Origin, form reader/parser, signed CSRF, network parser
// and SSR adapter; synthetic configuration/SDK/fetch. Authored, NOT RUN.
// No real identity, reviewed ingress, provider/store work, cookies or rollback proof.
describe("public POST context ordering (authored, NOT RUN)", () => {
  it("constructs exactly one request-local publishable SDK only after valid preflight", async () => {
    const context = await accountPostContext(request(), ["email"]);
    expect(context.configuration).toBe(configuration);
    expect(context.form).toEqual({ csrf: token, email: "synthetic@example.invalid" });
    expect(Object.getPrototypeOf(context.form)).toBeNull();
    expect(context.network).toBe("192.0.2.1");
    expect(context.auth.hasSessionCookies).toBe(false);
    expect(seams.sdk).toHaveBeenCalledTimes(1);
    expect(seams.sdk.mock.calls[0].slice(0, 2)).toEqual([
      configuration.supabaseUrl,
      configuration.publishableKey,
    ]);
    expect(transport).not.toHaveBeenCalled(); // Construction is not Auth execution.
  });

  it("does not acquire a body reader when account configuration is unavailable", async () => {
    seams.configuration.mockReturnValue({ state: "disabled" });
    const supplied = request();
    const acquire = vi.spyOn(supplied.body!, "getReader");
    await rejected(accountPostContext(supplied, ["email"]), 503);
    expect(acquire).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([
    { host: "other.example.invalid", "x-forwarded-host": "account.example.invalid" },
    { origin: "https://other.example.invalid" },
    { "sec-fetch-site": "same-site" },
  ])("denies an invalid request boundary before body reading: %j", async (headers) => {
    const supplied = request(undefined, headers);
    const acquire = vi.spyOn(supplied.body!, "getReader");
    await rejected(accountPostContext(supplied, ["email"]), 403);
    expect(acquire).not.toHaveBeenCalled();
  });

  it.each([
    ["csrf=synthetic&email=synthetic%40example.invalid", 403],
    [`csrf=${token}&csrf=${token}`, 400],
    [`csrf=${token}&metadata=owner`, 400],
    [`csrf=${token}&password=unexpected`, 400],
    [`email=synthetic%40example.invalid`, 403],
    [`csrf=${token}&email=%GG`, 400],
  ] as const)("denies form/CSRF failure before any SDK: %s", async (body, status) => {
    await rejected(accountPostContext(request(body), ["email"]), status);
  });

  it.each(["", "unknown", "192.0.2.1, 192.0.2.2", " 192.0.2.1", "192.0.2.1:443"])(
    "denies invalid trusted ingress input %s before SDK construction",
    async (network) => {
      // Request headers normalize surrounding HTTP whitespace; retain exact parser
      // whitespace coverage at its own seam instead of claiming raw-header evidence.
      const supplied = request(undefined, { "x-real-ip": network, "x-forwarded-for": "192.0.2.1" });
      if (network.startsWith(" ")) {
        const get = supplied.headers.get.bind(supplied.headers);
        vi.spyOn(supplied.headers, "get").mockImplementation((name) =>
          name === "x-real-ip" ? network : get(name),
        );
      }
      await rejected(accountPostContext(supplied, ["email"]), 503);
    },
  );

  it("normalizes a valid IPv6 ingress value without granting identity trust", async () => {
    const context = await accountPostContext(
      request(undefined, { "x-real-ip": "2001:DB8:0:0::1" }),
      ["email"],
    );
    expect(context.network).toBe("2001:db8::1");
    expect(seams.sdk).toHaveBeenCalledTimes(1);
    expect(transport).not.toHaveBeenCalled();
  });

  it("does not read or construct an SDK for an already-aborted Request", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort();
    const supplied = request(undefined, {}, controller.signal);
    const acquire = vi.spyOn(supplied.body!, "getReader");
    await rejected(accountPostContext(supplied, ["email"]), 400);
    expect(acquire).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels stalled partial input before CSRF/network/SDK continuation, without awaiting cleanup", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let reading!: () => void;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    const body = new ReadableStream<Uint8Array>({
      start(source) {
        source.enqueue(new TextEncoder().encode(`csrf=${token}&email=`));
      },
      cancel,
    });
    const supplied = request(body, {}, controller.signal);
    const acquire = supplied.body!.getReader.bind(supplied.body!);
    vi.spyOn(supplied.body!, "getReader").mockImplementation(() => {
      const reader = acquire();
      const next = reader.read.bind(reader);
      let calls = 0;
      vi.spyOn(reader, "read").mockImplementation(() => {
        calls += 1;
        if (calls === 2) reading();
        return next();
      });
      return reader;
    });
    const work = accountPostContext(supplied, ["email"]);
    const denial = rejected(work, 400);
    await started;
    controller.abort(new Error("Synthetic connection cancellation"));
    await denial;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("maps cancelled and unknown failures to fixed no-store denials without private details", async () => {
    for (const error of [
      new AccountRequestDenied(400),
      new Error("Synthetic private failure details"),
    ]) {
      const response = accountDenial(error);
      expect(response.status).toBe(error instanceof AccountRequestDenied ? 400 : 503);
      expect(await response.json()).toEqual({
        error:
          error instanceof AccountRequestDenied
            ? "This account request could not be accepted."
            : "Account access is unavailable.",
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("cdn-cache-control")).toBe("no-store");
      expect(response.headers.get("netlify-cdn-cache-control")).toBe("no-store");
      expect(response.headers.has("set-cookie")).toBe(false);
    }
    noProvider();
  });
});
