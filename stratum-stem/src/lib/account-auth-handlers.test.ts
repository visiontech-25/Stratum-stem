import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  ACCOUNT_REVIEW_GATES,
  type AccountRuntimeConfiguration,
} from "./account-runtime-configuration";
import { AccountRequestDenied, newAccountCsrf } from "./account-request-security";
import { newAccountBinding, requireAccountBinding } from "./account-oauth-binding";
import { openAccountHandoff, sealAccountHandoff } from "./account-callback-handoff";

vi.mock("server-only", () => ({}));
vi.mock("./account-auth-request", async (original) => ({
  ...(await original<typeof import("./account-auth-request")>()),
  createAccountAuthRequest: vi.fn(),
}));
vi.mock("./account-abuse-control", () => ({ requireAccountAttempt: vi.fn() }));
vi.mock("./account-captcha", () => ({
  requireAccountCaptcha: vi.fn(),
  accountCaptchaBinding: vi.fn(),
}));
vi.mock("./account-live-identity", () => ({
  verifyAccountIdentity: vi.fn(),
  verifyAccountTokenIdentity: vi.fn(),
  requireAccountIdentityRequest: vi.fn(),
  discardNewAccountSession: vi.fn(),
  revokeVerifiedAccountSession: vi.fn(),
}));
vi.mock("./account-session-fence", () => ({
  fenceAccountSession: vi.fn(),
  requireUnfencedAccountSession: vi.fn(),
}));
import { accountConfiguration } from "./account-http";
import {
  accountCookieName,
  accountNoStore,
  createAccountAuthRequest,
  type AccountAuthRequest,
} from "./account-auth-request";
import { requireAccountAttempt } from "./account-abuse-control";
import { requireAccountCaptcha } from "./account-captcha";
import {
  discardNewAccountSession,
  revokeVerifiedAccountSession,
  verifyAccountIdentity,
  verifyAccountTokenIdentity,
} from "./account-live-identity";
import { fenceAccountSession, requireUnfencedAccountSession } from "./account-session-fence";
import {
  accountCallback,
  accountCallbackStage,
  accountGoogle,
  accountLogout,
  accountPassword,
  accountResend,
  accountSignup,
} from "./account-auth-handlers";
import { ACCOUNT_RESEND_MESSAGE } from "./account-response-contract";

// All identities, provider replies and store acknowledgements below are synthetic mocks.
// Real HTTP/CSRF/forms/binding/encryption helpers exercise handler ordering, not hosted issuance or durable revocation.
const origin = "https://public.example";
const identity = {
  userId: "10000000-0000-4000-8000-000000000001",
  authSessionId: "20000000-0000-4000-8000-000000000002",
  assurance: "aal1",
  expiresAt: 1_900_000_000_000,
} as const;
const parameters = {
  code: "synthetic_code_1234",
  flowId: "synthetic_flow_1234",
  binding: "b".repeat(43),
};
let configuration: AccountRuntimeConfiguration;
let csrf: string;
let order: string[];
let adapter: ReturnType<typeof fakeAdapter>;
type SyntheticSessionReply = {
  data: { session: { access_token: string } | null; redirectType?: string | null };
  error: { message: string } | null;
};
function fakeAdapter() {
  return {
    configuration,
    hasSessionCookies: false,
    suppressAuthCookiePublication: vi.fn(),
    client: {
      auth: {
        exchangeCodeForSession: vi.fn<
          (
            ...args: Parameters<AccountAuthRequest["client"]["auth"]["exchangeCodeForSession"]>
          ) => Promise<SyntheticSessionReply>
        >(async () => {
          order.push("exchange");
          return {
            data: { session: { access_token: "synthetic-token" }, redirectType: null },
            error: null,
          };
        }),
        signInWithPassword: vi.fn<
          (
            ...args: Parameters<AccountAuthRequest["client"]["auth"]["signInWithPassword"]>
          ) => Promise<SyntheticSessionReply>
        >(async () => {
          order.push("password");
          return { data: { session: { access_token: "synthetic-token" } }, error: null };
        }),
        signUp: vi.fn<
          (
            ...args: Parameters<AccountAuthRequest["client"]["auth"]["signUp"]>
          ) => Promise<SyntheticSessionReply>
        >(async () => {
          order.push("signup");
          return { data: { session: null }, error: null };
        }),
        resend: vi.fn<
          (
            ...args: Parameters<AccountAuthRequest["client"]["auth"]["resend"]>
          ) => Promise<SyntheticSessionReply>
        >(async () => {
          order.push("resend");
          return { data: { session: null }, error: null };
        }),
        signInWithOAuth:
          vi.fn<
            (
              ...args: Parameters<AccountAuthRequest["client"]["auth"]["signInWithOAuth"]>
            ) => Promise<{ data: { url: string; flowId: string }; error: null }>
          >(),
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      },
    },
    clearAuthCookies: vi.fn(() => {
      order.push("clear-auth");
    }),
    finish: vi.fn((response: ReturnType<typeof accountNoStore>) => {
      order.push("finish");
      return accountNoStore(response);
    }),
  };
}
function request(
  path: string,
  method = "POST",
  fields: Record<string, string> = {},
  extraCookies: Record<string, string> = {},
  extraHeaders: Record<string, string> = {},
) {
  const cookies = { [accountCookieName(configuration, "csrf")]: csrf, ...extraCookies };
  return new NextRequest(new URL(path, origin), {
    method,
    headers: {
      host: "public.example",
      origin,
      "sec-fetch-site": "same-origin",
      "x-real-ip": "192.0.2.1",
      "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
      cookie: Object.entries(cookies)
        .map(([key, value]) => `${key}=${value}`)
        .join("; "),
      ...extraHeaders,
    },
    ...(method === "POST" ? { body: new URLSearchParams({ csrf, ...fields }) } : {}),
  });
}
function callbackCookies() {
  return {
    [accountCookieName(configuration, "binding")]: newAccountBinding(
      "google",
      configuration.csrfSecret,
      parameters.flowId,
      Date.now(),
      parameters.binding,
    ).cookie,
    [accountCookieName(configuration, "handoff")]: sealAccountHandoff(
      parameters,
      configuration.csrfSecret,
      origin,
    ),
  };
}
function expectNoExchange() {
  expect(adapter.client.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  expect(verifyAccountIdentity).not.toHaveBeenCalled();
  expect(requireUnfencedAccountSession).not.toHaveBeenCalled();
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
function holdCallbackClaim() {
  const entered = deferred<void>();
  const acknowledgement = deferred<void>();
  vi.mocked(requireAccountAttempt).mockImplementationOnce(() => {
    order.push("claim");
    entered.resolve(undefined);
    return acknowledgement.promise;
  });
  return { entered: entered.promise, acknowledgement };
}
// Deliberately a local nonce Set, not the real quota script or evidence of Redis durability.
function syntheticCallbackClaims(
  acknowledge: (nonce: string) => Promise<void> = async () => undefined,
) {
  const used = new Set<string>();
  vi.mocked(requireAccountAttempt).mockImplementation(
    async (config, kind, network, subject, nonce) => {
      expect(config).toEqual(configuration);
      expect(kind).toBe("callback");
      expect(network).toBe("192.0.2.1");
      expect(nonce).toBe(parameters.binding);
      expect(subject).toBe(nonce);
      if (!nonce || used.has(nonce)) throw new AccountRequestDenied(429);
      used.add(nonce);
      order.push("claim");
      await acknowledge(nonce);
    },
  );
  return used;
}
async function expectPreExchangeCallbackDenial(
  response: ReturnType<typeof accountNoStore>,
  status: number,
) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({
    error:
      status === 503
        ? "Account access is unavailable."
        : "This account request could not be accepted.",
  });
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
  expect(response.cookies.get(accountCookieName(configuration, "binding"))).toBeUndefined();
  expectNoExchange();
  expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
  expect(discardNewAccountSession).not.toHaveBeenCalled();
  expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  expect(fenceAccountSession).not.toHaveBeenCalled();
  expect(revokeVerifiedAccountSession).not.toHaveBeenCalled();
  expect(adapter.finish).toHaveBeenCalledExactlyOnceWith(response);
}
beforeEach(() => {
  vi.resetAllMocks();
  order = [];
  const environment = {
    NEXT_PUBLIC_APP_ORIGIN: origin,
    NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_" + "p".repeat(24),
    ACCOUNT_CSRF_SECRET: "s".repeat(64),
    ACCOUNT_RATE_LIMIT_REST_URL: "https://synthetic.upstash.io",
    ACCOUNT_RATE_LIMIT_REST_TOKEN: "t".repeat(40),
    ACCOUNT_ABUSE_NAMESPACE: "public-synthetic",
    ACCOUNT_TRUSTED_NETWORK_HEADER: "x-real-ip",
    ACCOUNT_TURNSTILE_SECRET: "t".repeat(40),
    NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY: "k".repeat(24),
  };
  for (const [field, value] of Object.entries(environment)) vi.stubEnv(field, value);
  for (const field of ACCOUNT_REVIEW_GATES) vi.stubEnv(field, "true");
  configuration = accountConfiguration();
  csrf = newAccountCsrf(configuration.csrfSecret);
  adapter = fakeAdapter();
  vi.mocked(createAccountAuthRequest).mockReturnValue(adapter as unknown as AccountAuthRequest);
  vi.mocked(requireAccountAttempt).mockImplementation(async () => {
    order.push("claim");
  });
  vi.mocked(requireAccountCaptcha).mockImplementation(async () => {
    order.push("captcha");
  });
  vi.mocked(verifyAccountIdentity).mockImplementation(async () => {
    order.push("identity");
    return identity;
  });
  vi.mocked(verifyAccountTokenIdentity).mockImplementation(async (_auth, token) => {
    expect(token).toBe("synthetic-token");
    order.push("identity");
    return identity;
  });
  vi.mocked(requireUnfencedAccountSession).mockImplementation(async () => {
    order.push("fence-read");
  });
  vi.mocked(fenceAccountSession).mockImplementation(async () => {
    order.push("fence-write");
  });
  vi.mocked(revokeVerifiedAccountSession).mockImplementation(async () => {
    order.push("provider-logout");
    return true;
  });
  vi.mocked(discardNewAccountSession).mockImplementation(async (auth) => {
    order.push("cleanup");
    auth.clearAuthCookies();
    return false;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("public account handler orchestration (mocked Auth and stores; execution deferred)", () => {
  it("GET stages an encrypted handoff with a clean fixed redirect, without exchange, identity or store calls", async () => {
    const url = new URL("/auth/callback", origin);
    for (const [field, value] of Object.entries({
      code: parameters.code,
      sb_flow_id: parameters.flowId,
      binding: parameters.binding,
    }))
      url.searchParams.set(field, value);
    const response = await accountCallbackStage(
      request(url.pathname + url.search, "GET", {}, callbackCookies()),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${origin}/auth/continue`);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).not.toContain(parameters.code);
    const handoff = response.cookies.get(accountCookieName(configuration, "handoff"))!;
    expect(handoff.maxAge).toBe(120);
    expect(handoff.httpOnly).toBe(true);
    expect(handoff.secure).toBe(true);
    expect(handoff.domain).toBeUndefined();
    expect(openAccountHandoff(handoff.value, configuration.csrfSecret, origin)).toEqual(parameters);
    expectNoExchange();
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expect(fenceAccountSession).not.toHaveBeenCalled();
    expect(adapter.finish).not.toHaveBeenCalled();
  });
  it("rejects hostile stage requests without replacing a handoff or calling stores", async () => {
    for (const [path, headers] of [
      ["/auth/callback?error=never-reflected-provider-detail", {}],
      ["/auth/callback", { host: "hostile.example" }],
    ] as const) {
      const response = await accountCallbackStage(
        request(path, "GET", {}, callbackCookies(), headers),
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(await response.text()).not.toContain("never-reflected-provider-detail");
    }
    expectNoExchange();
    expect(requireAccountAttempt).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    "denies bound=%s provider errors without staging, cookie mutation or external work",
    async (bound) => {
      const query = new URLSearchParams({
        error: "access_denied",
        error_code: "provider_denied",
        error_description: "<script>never-reflected-provider-detail</script>",
      });
      if (bound) {
        query.set("sb_flow_id", parameters.flowId);
        query.set("binding", parameters.binding);
      }
      const response = await accountCallbackStage(
        request(`/auth/callback?${query}`, "GET", {}, callbackCookies()),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({
        error: "This account request could not be accepted.",
      });
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.has("location")).toBe(false);
      expect(createAccountAuthRequest).not.toHaveBeenCalled();
      expectNoExchange();
      expect(requireAccountAttempt).not.toHaveBeenCalled();
      expect(requireAccountCaptcha).not.toHaveBeenCalled();
      expect(discardNewAccountSession).not.toHaveBeenCalled();
      expect(fenceAccountSession).not.toHaveBeenCalled();
      expect(revokeVerifiedAccountSession).not.toHaveBeenCalled();
      expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
      expect(adapter.finish).not.toHaveBeenCalled();
    },
  );
  it.each([
    "missing",
    "tampered",
    "wrong-nonce",
    "wrong-flow",
    "expired",
    "partial",
    "ambiguous",
  ] as const)(
    "rejects %s provider-error binding without changing a prior handoff",
    async (variant) => {
      const query = new URLSearchParams({
        error: "access_denied",
        sb_flow_id: parameters.flowId,
        binding: parameters.binding,
      });
      const cookies = callbackCookies();
      if (variant === "missing") cookies[accountCookieName(configuration, "binding")] = "";
      if (variant === "tampered") cookies[accountCookieName(configuration, "binding")] = "invalid";
      if (variant === "wrong-nonce") query.set("binding", "c".repeat(43));
      if (variant === "wrong-flow") query.set("sb_flow_id", "other_synthetic_flow");
      if (variant === "expired")
        cookies[accountCookieName(configuration, "binding")] = newAccountBinding(
          "google",
          configuration.csrfSecret,
          parameters.flowId,
          Date.now() - 600_000,
          parameters.binding,
        ).cookie;
      if (variant === "partial") query.delete("binding");
      if (variant === "ambiguous") query.set("code", parameters.code);
      const response = await accountCallbackStage(
        request(`/auth/callback?${query}`, "GET", {}, cookies),
      );
      expect(response.status).toBe(variant === "partial" || variant === "ambiguous" ? 400 : 403);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(createAccountAuthRequest).not.toHaveBeenCalled();
      expectNoExchange();
      expect(requireAccountAttempt).not.toHaveBeenCalled();
      expect(discardNewAccountSession).not.toHaveBeenCalled();
      expect(adapter.finish).not.toHaveBeenCalled();
      expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
    },
  );
  it("leaves a separately staged success and its encrypted handoff untouched after an error GET", async () => {
    const successQuery = new URLSearchParams({
      code: parameters.code,
      sb_flow_id: parameters.flowId,
      binding: parameters.binding,
    });
    const successful = accountCallbackStage(
      request(`/auth/callback?${successQuery}`, "GET", {}, callbackCookies()),
    );
    const denied = accountCallbackStage(
      request("/auth/callback?error=access_denied", "GET", {}, callbackCookies()),
    );
    const [success, failure] = await Promise.all([successful, denied]);
    expect(success.status).toBe(303);
    expect(failure.status).toBe(401);
    expect(
      openAccountHandoff(
        success.cookies.get(accountCookieName(configuration, "handoff"))!.value,
        configuration.csrfSecret,
        origin,
      ),
    ).toEqual(parameters);
    expect(failure.headers.has("set-cookie")).toBe(false);
    expect(createAccountAuthRequest).toHaveBeenCalledTimes(1);
    expectNoExchange();
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
    expect(adapter.finish).not.toHaveBeenCalled();
    // Synthetic adapter with real response/encryption helpers, not browser concurrency.
  });
  it("claims the callback before explicit-flow exchange and checks identity/fence before response cookie delivery", async () => {
    const response = await accountCallback(
      request("/auth/callback", "POST", {}, callbackCookies()),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "identity_verified", next: "/account" });
    expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith(
      parameters.code,
      { flowId: parameters.flowId },
    );
    expect(requireAccountAttempt).toHaveBeenCalledExactlyOnceWith(
      configuration,
      "callback",
      "192.0.2.1",
      parameters.binding,
      parameters.binding,
    );
    expect(order).toEqual(["claim", "exchange", "identity", "fence-read", "finish"]);
    expect(verifyAccountTokenIdentity).toHaveBeenCalledExactlyOnceWith(adapter, "synthetic-token");
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
    for (const suffix of ["binding", "handoff"])
      expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
  });
  it("rejects browser-supplied codes, wrong Origin, mismatched CSRF and unreviewed network before adapter creation", async () => {
    const cases = [
      request("/auth/callback", "POST", { code: parameters.code }, callbackCookies()),
      request("/auth/callback", "POST", {}, callbackCookies(), {
        origin: "https://hostile.example",
      }),
      request("/auth/callback", "POST", { csrf: "invalid" }, callbackCookies()),
      request("/auth/callback", "POST", {}, callbackCookies(), {
        "x-real-ip": "",
        "x-forwarded-for": "192.0.2.1",
      }),
    ];
    for (const input of cases) {
      const response = await accountCallback(input);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.has("set-cookie")).toBe(false);
    }
    expect(createAccountAuthRequest).not.toHaveBeenCalled();
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expectNoExchange();
  });
  it("does not replace an existing session on callback or password initiation", async () => {
    adapter.hasSessionCookies = true;
    const callback = await accountCallback(
      request("/auth/callback", "POST", {}, callbackCookies()),
    );
    const password = await accountPassword(
      request("/api/account/password", "POST", {
        email: "synthetic@example.invalid",
        password: "synthetic-password",
        auth_captcha: "synthetic-auth-captcha",
      }),
    );
    expect(callback.status).toBe(409);
    expect(password.status).toBe(409);
    expect(callback.headers.has("set-cookie")).toBe(false);
    expect(password.headers.has("set-cookie")).toBe(false);
    expectNoExchange();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
    expect(requireAccountAttempt).not.toHaveBeenCalled();
  });
  it("checks password identity and fence before delivering success and expiring obsolete callback cookies", async () => {
    const fields = {
      email: "synthetic@example.invalid",
      password: " x ",
      auth_captcha: "hosted-auth-token",
    };
    const response = await accountPassword(
      request("/api/account/password", "POST", fields, callbackCookies()),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "identity_verified", next: "/account" });
    expect(adapter.client.auth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
      email: fields.email,
      password: " x ",
      options: { captchaToken: fields.auth_captcha },
    });
    expect(order).toEqual(["claim", "clear-auth", "password", "identity", "fence-read", "finish"]);
    for (const suffix of ["binding", "handoff"])
      expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
    expect(requireAccountCaptcha).not.toHaveBeenCalled();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
  });
  it("expires obsolete callback cookies after ordinary password rejection without claiming provider cleanup", async () => {
    adapter.client.auth.signInWithPassword.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "never-reflected-credentials-detail" },
    });
    const response = await accountPassword(
      request(
        "/api/account/password",
        "POST",
        {
          email: "synthetic@example.invalid",
          password: "synthetic-password",
          auth_captcha: "hosted-auth-token",
        },
        callbackCookies(),
      ),
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "This account request could not be accepted." });
    for (const suffix of ["binding", "handoff"])
      expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
    expect(adapter.clearAuthCookies).toHaveBeenCalledTimes(2);
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
    expect(adapter.client.auth.signInWithPassword).toHaveBeenCalledOnce();
  });
  it("preserves unrelated callback cookies when the password attempt gate denies before Auth", async () => {
    vi.mocked(requireAccountAttempt).mockRejectedValueOnce(new AccountRequestDenied(429));
    const response = await accountPassword(
      request(
        "/api/account/password",
        "POST",
        {
          email: "synthetic@example.invalid",
          password: "synthetic-password",
          auth_captcha: "hosted-auth-token",
        },
        callbackCookies(),
      ),
    );
    expect(response.status).toBe(429);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
    expect(adapter.client.auth.signInWithPassword).not.toHaveBeenCalled();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
  });
  it("reports unknown cleanup for a lost password reply without repeating sign-in", async () => {
    adapter.client.auth.signInWithPassword.mockRejectedValueOnce(
      new Error("never-reflected-provider-detail"),
    );
    const response = await accountPassword(
      request(
        "/api/account/password",
        "POST",
        {
          email: "synthetic@example.invalid",
          password: "synthetic-password",
          auth_captcha: "hosted-auth-token",
        },
        callbackCookies(),
      ),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Account access could not be completed.",
      cleanup: "unknown",
    });
    expect(adapter.client.auth.signInWithPassword).toHaveBeenCalledOnce();
    expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
    expect(discardNewAccountSession).toHaveBeenCalledWith(adapter, undefined);
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
    for (const suffix of ["binding", "handoff"])
      expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
  });
  it.each(["password", "signup", "resend", "callback"] as const)(
    "never adopts an adapter session after a lost %s reply, even if cleanup reports acknowledgement",
    async (command) => {
      const handlers = {
        password: accountPassword,
        signup: accountSignup,
        resend: accountResend,
        callback: accountCallback,
      };
      const operations = {
        password: adapter.client.auth.signInWithPassword,
        signup: adapter.client.auth.signUp,
        resend: adapter.client.auth.resend,
        callback: adapter.client.auth.exchangeCodeForSession,
      };
      operations[command].mockRejectedValueOnce(new Error("never-reflected-lost-reply"));
      adapter.client.auth.getSession.mockImplementationOnce(async () => {
        throw new Error("Session lookup must not authorize cleanup");
      });
      vi.mocked(discardNewAccountSession).mockImplementationOnce(async (auth) => {
        auth.clearAuthCookies();
        return true;
      });
      const fields: Record<string, string> =
        command === "callback"
          ? {}
          : {
              email: "synthetic@example.invalid",
              auth_captcha: "hosted-auth-token",
              ...(command !== "resend" ? { password: "synthetic-password" } : {}),
              ...(command !== "password" ? { captcha: "application-token" } : {}),
            };
      const path = command === "callback" ? "/auth/callback" : `/api/account/${command}`;
      const response = await handlers[command](request(path, "POST", fields, callbackCookies()));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: "Account access could not be completed.",
        cleanup: "unknown",
      });
      expect(operations[command]).toHaveBeenCalledOnce();
      expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
      expect(discardNewAccountSession).toHaveBeenCalledExactlyOnceWith(adapter, undefined);
      expect(verifyAccountIdentity).not.toHaveBeenCalled();
      expect(fenceAccountSession).not.toHaveBeenCalled();
      expect(revokeVerifiedAccountSession).not.toHaveBeenCalled();
      for (const suffix of ["binding", "handoff"])
        expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
    },
  );

  it.each(["password", "signup", "resend", "callback"] as const)(
    "does not authorize cleanup from an error-with-token %s reply",
    async (command) => {
      const handlers = {
        password: accountPassword,
        signup: accountSignup,
        resend: accountResend,
        callback: accountCallback,
      };
      const operations = {
        password: adapter.client.auth.signInWithPassword,
        signup: adapter.client.auth.signUp,
        resend: adapter.client.auth.resend,
        callback: adapter.client.auth.exchangeCodeForSession,
      };
      operations[command].mockResolvedValueOnce({
        data: { session: { access_token: "synthetic-untrusted-error-token" } },
        error: { message: "never-reflected-provider-detail" },
      });
      const fields: Record<string, string> =
        command === "callback"
          ? {}
          : {
              email: "synthetic@example.invalid",
              auth_captcha: "hosted-auth-token",
              ...(command !== "resend" ? { password: "synthetic-password" } : {}),
              ...(command !== "password" ? { captcha: "application-token" } : {}),
            };
      const path = command === "callback" ? "/auth/callback" : `/api/account/${command}`;
      const response = await handlers[command](request(path, "POST", fields, callbackCookies()));
      expect(response.status).toBe(command === "password" ? 401 : 503);
      expect(operations[command]).toHaveBeenCalledOnce();
      if (command === "password") expect(discardNewAccountSession).not.toHaveBeenCalled();
      else expect(discardNewAccountSession).toHaveBeenCalledExactlyOnceWith(adapter, undefined);
      expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
      expect(discardNewAccountSession).not.toHaveBeenCalledWith(
        adapter,
        "synthetic-untrusted-error-token",
      );
      expect(verifyAccountIdentity).not.toHaveBeenCalled();
      expect(await response.text()).not.toContain("never-reflected-provider-detail");
    },
  );

  it.each(["password", "signup", "resend", "callback"] as const)(
    "does not authorize cleanup from an empty-token %s session",
    async (command) => {
      const handlers = {
        password: accountPassword,
        signup: accountSignup,
        resend: accountResend,
        callback: accountCallback,
      };
      const operations = {
        password: adapter.client.auth.signInWithPassword,
        signup: adapter.client.auth.signUp,
        resend: adapter.client.auth.resend,
        callback: adapter.client.auth.exchangeCodeForSession,
      };
      operations[command].mockResolvedValueOnce({
        data: { session: { access_token: "" } },
        error: null,
      });
      const fields: Record<string, string> =
        command === "callback"
          ? {}
          : {
              email: "synthetic@example.invalid",
              auth_captcha: "hosted-auth-token",
              ...(command !== "resend" ? { password: "synthetic-password" } : {}),
              ...(command !== "password" ? { captcha: "application-token" } : {}),
            };
      const path = command === "callback" ? "/auth/callback" : `/api/account/${command}`;
      const response = await handlers[command](request(path, "POST", fields, callbackCookies()));
      expect(response.status).toBe(command === "password" ? 401 : 503);
      expect(operations[command]).toHaveBeenCalledOnce();
      expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
      if (command === "password") expect(discardNewAccountSession).not.toHaveBeenCalled();
      else {
        expect(discardNewAccountSession).toHaveBeenCalledExactlyOnceWith(adapter, undefined);
        expect(await response.json()).toEqual({
          error: "Account access could not be completed.",
          cleanup: "unknown",
        });
      }
      expect(verifyAccountIdentity).not.toHaveBeenCalled();
    },
  );

  it("never exchanges when the shared claim fails, and clears only the staged handoff", async () => {
    vi.mocked(requireAccountAttempt).mockRejectedValueOnce(new AccountRequestDenied(429));
    const response = await accountCallback(
      request("/auth/callback", "POST", {}, callbackCookies()),
    );
    expect(response.status).toBe(429);
    expectNoExchange();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
    expect(response.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
    expect(response.cookies.get(accountCookieName(configuration, "binding"))).toBeUndefined();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  });
  // Authored, NOT RUN: real local crypto/HTTP with synthetic clocks, claims and adapters.
  // These waits/Sets do not establish service atomicity, retention or browser cookie concurrency.
  it("waits for claim acknowledgement before the sole fresh selected-flow exchange", async () => {
    const gate = holdCallbackClaim();
    const work = accountCallback(request("/auth/callback", "POST", {}, callbackCookies()));
    await gate.entered;
    expectNoExchange();
    expect(adapter.finish).not.toHaveBeenCalled();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
    expect(requireAccountAttempt).toHaveBeenCalledExactlyOnceWith(
      configuration,
      "callback",
      "192.0.2.1",
      parameters.binding,
      parameters.binding,
    );
    gate.acknowledgement.resolve(undefined);
    const response = await work;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "identity_verified", next: "/account" });
    expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith(
      parameters.code,
      { flowId: parameters.flowId },
    );
    expect(order).toEqual(["claim", "exchange", "identity", "fence-read", "finish"]);
  });
  it.each(["handoff", "binding"] as const)(
    "denies %s expiry during the claim wait without releasing the modeled claim",
    async (expired) => {
      const started = 1_900_000_000_000;
      let now = started;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const cookies = {
        [accountCookieName(configuration, "binding")]: newAccountBinding(
          "google",
          configuration.csrfSecret,
          parameters.flowId,
          started - (expired === "binding" ? 599_000 : 0),
          parameters.binding,
        ).cookie,
        [accountCookieName(configuration, "handoff")]: sealAccountHandoff(
          parameters,
          configuration.csrfSecret,
          origin,
          started - (expired === "handoff" ? 119_999 : 0),
        ),
      };
      const entered = deferred<void>();
      const acknowledgement = deferred<void>();
      const used = syntheticCallbackClaims(async () => {
        entered.resolve(undefined);
        await acknowledgement.promise;
      });
      const work = accountCallback(request("/auth/callback", "POST", {}, cookies));
      await entered.promise;
      expectNoExchange();
      expect(adapter.finish).not.toHaveBeenCalled();
      expect(used.has(parameters.binding)).toBe(true);
      now += expired === "handoff" ? 1 : 1_000;
      acknowledgement.resolve(undefined);
      await expectPreExchangeCallbackDenial(await work, expired === "handoff" ? 400 : 403);
      expect(requireAccountAttempt).toHaveBeenCalledOnce();
      expect(used.has(parameters.binding)).toBe(true);
      // Freshly reissued original-nonce cookies cannot turn the retained modeled claim into another attempt.
      adapter.finish.mockClear();
      await expectPreExchangeCallbackDenial(
        await accountCallback(request("/auth/callback", "POST", {}, callbackCookies())),
        429,
      );
      expect(requireAccountAttempt).toHaveBeenCalledTimes(2);
      expect(used.size).toBe(1);
    },
  );
  it("denies a handoff that becomes future-issued when the clock moves backward during the wait", async () => {
    const started = 1_900_000_000_000;
    let now = started;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const gate = holdCallbackClaim();
    const work = accountCallback(request("/auth/callback", "POST", {}, callbackCookies()));
    await gate.entered;
    now -= 1;
    gate.acknowledgement.resolve(undefined);
    await expectPreExchangeCallbackDenial(await work, 400);
    expect(requireAccountAttempt).toHaveBeenCalledOnce();
  });
  it.each(["denial", "lost"] as const)(
    "contains a deferred claim %s before exchange with the existing denial/finish contract",
    async (outcome) => {
      const gate = holdCallbackClaim();
      const work = accountCallback(request("/auth/callback", "POST", {}, callbackCookies()));
      await gate.entered;
      expectNoExchange();
      expect(adapter.finish).not.toHaveBeenCalled();
      expect(discardNewAccountSession).not.toHaveBeenCalled();
      gate.acknowledgement.reject(
        outcome === "denial"
          ? new AccountRequestDenied(429)
          : new Error("synthetic-private-claim-detail"),
      );
      await expectPreExchangeCallbackDenial(await work, outcome === "denial" ? 429 : 503);
      expect(requireAccountAttempt).toHaveBeenCalledOnce();
    },
  );
  it("revalidates the captured handoff and binding rather than replacement request-cookie values", async () => {
    const original = request("/auth/callback", "POST", {}, callbackCookies());
    const gate = holdCallbackClaim();
    const work = accountCallback(original);
    await gate.entered;
    const replacement = {
      code: "synthetic_other_code_1234",
      flowId: "synthetic_other_flow_1234",
      binding: "c".repeat(43),
    };
    original.cookies.set(
      accountCookieName(configuration, "handoff"),
      sealAccountHandoff(replacement, configuration.csrfSecret, origin),
    );
    original.cookies.set(
      accountCookieName(configuration, "binding"),
      newAccountBinding(
        "google",
        configuration.csrfSecret,
        replacement.flowId,
        Date.now(),
        replacement.binding,
      ).cookie,
    );
    gate.acknowledgement.resolve(undefined);
    expect((await work).status).toBe(200);
    expect(requireAccountAttempt).toHaveBeenCalledExactlyOnceWith(
      configuration,
      "callback",
      "192.0.2.1",
      parameters.binding,
      parameters.binding,
    );
    expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith(
      parameters.code,
      { flowId: parameters.flowId },
    );
    // NextRequest jar mutation is a local fixture, not actual cross-tab cookie propagation.
  });
  it("denies replay after a modeled claim is consumed but its acknowledgement is lost", async () => {
    const used = syntheticCallbackClaims(async () => {
      throw new Error("synthetic-private-lost-claim");
    });
    const cookies = callbackCookies();
    await expectPreExchangeCallbackDenial(
      await accountCallback(request("/auth/callback", "POST", {}, cookies)),
      503,
    );
    expect(used.has(parameters.binding)).toBe(true);
    adapter.finish.mockClear();
    await expectPreExchangeCallbackDenial(
      await accountCallback(request("/auth/callback", "POST", {}, cookies)),
      429,
    );
    expect(requireAccountAttempt).toHaveBeenCalledTimes(2);
    expect(used.size).toBe(1);
  });
  it("allows one synthetic overlapping nonce claimant with separate request adapters", async () => {
    const first = adapter;
    const second = fakeAdapter();
    const entered = deferred<void>();
    const acknowledgement = deferred<void>();
    const used = syntheticCallbackClaims(async () => {
      entered.resolve(undefined);
      await acknowledgement.promise;
    });
    vi.mocked(createAccountAuthRequest)
      .mockReturnValueOnce(first as unknown as AccountAuthRequest)
      .mockReturnValueOnce(second as unknown as AccountAuthRequest);
    const cookies = callbackCookies();
    const firstWork = accountCallback(request("/auth/callback", "POST", {}, cookies));
    await entered.promise;
    const denied = await accountCallback(request("/auth/callback", "POST", {}, cookies));
    expect(denied.status).toBe(429);
    expect(await denied.json()).toEqual({ error: "This account request could not be accepted." });
    expect(second.client.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(second.finish).toHaveBeenCalledOnce();
    expect(first.finish).not.toHaveBeenCalled();
    expectNoExchange();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
    acknowledgement.resolve(undefined);
    expect((await firstWork).status).toBe(200);
    expect(first.client.auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith(
      parameters.code,
      { flowId: parameters.flowId },
    );
    expect(requireAccountAttempt).toHaveBeenCalledTimes(2);
    expect(used.size).toBe(1);
  });
  it.each([
    "verified",
    "provider-error",
    "lost-exchange",
    "identity-denial",
    "fence-denial",
  ] as const)(
    "retains the modeled nonce claim after %s without a second provider exchange",
    async (outcome) => {
      const used = syntheticCallbackClaims();
      const cookies = callbackCookies();
      if (outcome === "provider-error")
        adapter.client.auth.exchangeCodeForSession.mockResolvedValueOnce({
          data: { session: null },
          error: { message: "synthetic-private-provider-detail" },
        });
      if (outcome === "lost-exchange")
        adapter.client.auth.exchangeCodeForSession.mockRejectedValueOnce(
          new Error("synthetic-private-lost-exchange"),
        );
      if (outcome === "identity-denial")
        vi.mocked(verifyAccountTokenIdentity).mockRejectedValueOnce(new AccountRequestDenied(401));
      if (outcome === "fence-denial")
        vi.mocked(requireUnfencedAccountSession).mockRejectedValueOnce(
          new AccountRequestDenied(401),
        );
      const response = await accountCallback(request("/auth/callback", "POST", {}, cookies));
      expect(response.status).toBe(outcome === "verified" ? 200 : 503);
      expect(await response.json()).toEqual(
        outcome === "verified"
          ? { state: "identity_verified", next: "/account" }
          : { error: "Account access could not be completed.", cleanup: "unknown" },
      );
      const cleanupCount = outcome === "verified" ? 0 : 1;
      expect(discardNewAccountSession).toHaveBeenCalledTimes(cleanupCount);
      if (cleanupCount)
        expect(discardNewAccountSession).toHaveBeenCalledWith(
          adapter,
          outcome === "provider-error" || outcome === "lost-exchange"
            ? undefined
            : "synthetic-token",
        );
      expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledOnce();
      expect(used.has(parameters.binding)).toBe(true);
      const identities = vi.mocked(verifyAccountTokenIdentity).mock.calls.length;
      const fenceReads = vi.mocked(requireUnfencedAccountSession).mock.calls.length;
      const finishes = adapter.finish.mock.calls.length;
      const replay = await accountCallback(request("/auth/callback", "POST", {}, cookies));
      expect(replay.status).toBe(429);
      expect(await replay.json()).toEqual({ error: "This account request could not be accepted." });
      expect(replay.headers.get("cache-control")).toContain("no-store");
      expect(replay.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
      expect(replay.cookies.get(accountCookieName(configuration, "binding"))).toBeUndefined();
      expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledOnce();
      expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
      expect(discardNewAccountSession).toHaveBeenCalledTimes(cleanupCount);
      expect(verifyAccountTokenIdentity).toHaveBeenCalledTimes(identities);
      expect(requireUnfencedAccountSession).toHaveBeenCalledTimes(fenceReads);
      expect(adapter.finish).toHaveBeenCalledTimes(finishes + 1);
      expect(requireAccountAttempt).toHaveBeenCalledTimes(2);
      expect(used.size).toBe(1);
    },
  );
  it("cleans an observed new session after identity failure without claiming provider revocation", async () => {
    vi.mocked(verifyAccountTokenIdentity).mockRejectedValueOnce(new AccountRequestDenied(401));
    const response = await accountCallback(
      request("/auth/callback", "POST", {}, callbackCookies()),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Account access could not be completed.",
      cleanup: "unknown",
    });
    expect(discardNewAccountSession).toHaveBeenCalledExactlyOnceWith(adapter, "synthetic-token");
    expect(requireUnfencedAccountSession).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).toHaveBeenCalledOnce();
    expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledOnce();
  });
  it("rejects a fenced identity before delivery and reports acknowledged cleanup only when returned", async () => {
    vi.mocked(requireUnfencedAccountSession).mockRejectedValueOnce(new AccountRequestDenied(401));
    vi.mocked(discardNewAccountSession).mockImplementationOnce(async (auth) => {
      auth.clearAuthCookies();
      return true;
    });
    const response = await accountCallback(
      request("/auth/callback", "POST", {}, callbackCookies()),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Account access could not be completed.",
      cleanup: "provider_acknowledged",
    });
    expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledOnce();
  });
  it("reports unknown cleanup for a lost exchange response and does not exchange again", async () => {
    adapter.client.auth.exchangeCodeForSession.mockRejectedValueOnce(
      new Error("synthetic-provider-detail"),
    );
    const response = await accountCallback(
      request("/auth/callback", "POST", {}, callbackCookies()),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Account access could not be completed.",
      cleanup: "unknown",
    });
    expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
    expect(discardNewAccountSession).toHaveBeenCalledWith(adapter, undefined);
    expect(adapter.client.auth.exchangeCodeForSession).toHaveBeenCalledOnce();
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
  });
  it("forwards only supported signup identity fields and independent CAPTCHA tokens, never legal or role metadata", async () => {
    const response = await accountSignup(
      request("/api/account/signup", "POST", {
        email: "synthetic@example.invalid",
        password: "synthetic-password",
        captcha: "application-token",
        auth_captcha: "hosted-auth-token",
      }),
    );
    expect(response.status).toBe(202);
    expect((await response.json()).state).toBe("confirmation_requested");
    expect(order).toEqual(["claim", "captcha", "clear-auth", "signup", "finish"]);
    const input = adapter.client.auth.signUp.mock.calls[0]?.[0] as unknown as {
      email: string;
      password: string;
      options: Record<string, string>;
    };
    expect(Object.keys(input).sort()).toEqual(["email", "options", "password"]);
    expect(Object.keys(input.options).sort()).toEqual(["captchaToken", "emailRedirectTo"]);
    expect(input.options.captchaToken).toBe("hosted-auth-token");
    const callback = new URL(input.options.emailRedirectTo);
    expect(callback.origin).toBe(origin);
    expect(callback.pathname).toBe("/auth/callback");
    expect([...callback.searchParams.keys()]).toEqual(["binding"]);
    expect(requireAccountCaptcha).toHaveBeenCalledWith(
      configuration,
      "application-token",
      "account_signup",
      csrf,
      "192.0.2.1",
    );
    expect(response.cookies.get(accountCookieName(configuration, "binding"))?.maxAge).toBe(600);
    expect(response.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
  });
  it("keeps a normalized signup name as display metadata without deriving customer authority", async () => {
    const response = await accountSignup(
      request("/api/account/signup", "POST", {
        email: "synthetic@example.invalid",
        password: "synthetic-password",
        full_name: "  Ada Student  ",
        captcha: "application-token",
        auth_captcha: "hosted-auth-token",
      }),
    );
    expect(response.status).toBe(202);
    expect(adapter.client.auth.signUp.mock.calls[0]?.[0].options?.data).toEqual({
      full_name: "Ada Student",
    });
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
    expect(requireUnfencedAccountSession).not.toHaveBeenCalled();
  });
  it.each(["", " ", "n".repeat(121), "name\u0000", "name\nline"])(
    "rejects malformed signup display names before provider work (%j)",
    async (full_name) => {
      const response = await accountSignup(
        request("/api/account/signup", "POST", {
          email: "synthetic@example.invalid",
          password: "synthetic-password",
          full_name,
          captcha: "application-token",
          auth_captcha: "hosted-auth-token",
        }),
      );
      expect(response.status).toBe(400);
      expect(requireAccountAttempt).not.toHaveBeenCalled();
      expect(adapter.client.auth.signUp).not.toHaveBeenCalled();
    },
  );
  it("uses the same generic signup reply for provider rejection without promising delivery or retaining an old handoff", async () => {
    adapter.client.auth.signUp.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "never-reflected-existing-email" },
    });
    const response = await accountSignup(
      request(
        "/api/account/signup",
        "POST",
        {
          email: "synthetic@example.invalid",
          password: "synthetic-password",
          captcha: "application-token",
          auth_captcha: "hosted-auth-token",
        },
        callbackCookies(),
      ),
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      state: "confirmation_requested",
      message:
        "If signup can proceed, use the confirmation email in this browser within ten minutes. No customer account or terms acceptance has been created.",
    });
    expect(response.cookies.get(accountCookieName(configuration, "binding"))?.maxAge).toBe(600);
    expect(response.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
    expect(adapter.clearAuthCookies).toHaveBeenCalledTimes(2);
    expect(discardNewAccountSession).not.toHaveBeenCalled();
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
  });
  it("rejects reusing one signup CAPTCHA and does not request Auth after application CAPTCHA rejection", async () => {
    const fields = {
      email: "synthetic@example.invalid",
      password: "synthetic-password",
      captcha: "same-token",
      auth_captcha: "same-token",
    };
    expect((await accountSignup(request("/api/account/signup", "POST", fields))).status).toBe(400);
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    vi.mocked(requireAccountCaptcha).mockRejectedValueOnce(new AccountRequestDenied(403));
    expect(
      (
        await accountSignup(
          request("/api/account/signup", "POST", { ...fields, auth_captcha: "different-token" }),
        )
      ).status,
    ).toBe(403);
    expect(adapter.client.auth.signUp).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  });
  it("treats an unexpected signup session as a confirmation-configuration breach, not signup success", async () => {
    adapter.client.auth.signUp.mockResolvedValueOnce({
      data: { session: { access_token: "synthetic-token" } },
      error: null,
    });
    const response = await accountSignup(
      request("/api/account/signup", "POST", {
        email: "synthetic@example.invalid",
        password: "synthetic-password",
        captcha: "application-token",
        auth_captcha: "hosted-auth-token",
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Account access could not be completed.",
      cleanup: "unknown",
    });
    expect(discardNewAccountSession).toHaveBeenCalledWith(adapter, "synthetic-token");
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
  });
  it("rejects resend password, metadata and identity extras before adapter creation", async () => {
    const fields = {
      email: "synthetic@example.invalid",
      captcha: "application-token",
      auth_captcha: "hosted-auth-token",
    };
    for (const extra of [
      "password",
      "data",
      "user_metadata",
      "termsAccepted",
      "email_verified",
      "role",
      "userId",
    ]) {
      const response = await accountResend(
        request("/api/account/resend", "POST", { ...fields, [extra]: "never-accepted" }),
      );
      expect(response.status).toBe(400);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(await response.json()).toEqual({
        error: "This account request could not be accepted.",
      });
    }
    expect(createAccountAuthRequest).not.toHaveBeenCalled();
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expect(requireAccountCaptcha).not.toHaveBeenCalled();
    expect(adapter.client.auth.resend).not.toHaveBeenCalled();
  });
  it("rejects resend Host, Origin, fetch metadata, CSRF and untrusted ingress before adapter creation", async () => {
    const fields = {
      email: "synthetic@example.invalid",
      captcha: "application-token",
      auth_captcha: "hosted-auth-token",
    };
    const cases = [
      request("/api/account/resend", "POST", fields, {}, { host: "hostile.example" }),
      request("/api/account/resend", "POST", fields, {}, { origin: "https://hostile.example" }),
      request("/api/account/resend", "POST", fields, {}, { "sec-fetch-site": "cross-site" }),
      request("/api/account/resend", "POST", { ...fields, csrf: "invalid" }),
      request(
        "/api/account/resend",
        "POST",
        fields,
        {},
        { "x-real-ip": "", "x-forwarded-for": "192.0.2.1" },
      ),
    ];
    for (const input of cases) {
      const response = await accountResend(input);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(createAccountAuthRequest).not.toHaveBeenCalled();
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expect(requireAccountCaptcha).not.toHaveBeenCalled();
    expect(adapter.client.auth.resend).not.toHaveBeenCalled();
  });
  it("keeps resend disabled until reviewed and never switches an incoming session", async () => {
    const fields = {
      email: "synthetic@example.invalid",
      captcha: "application-token",
      auth_captcha: "hosted-auth-token",
    };
    vi.stubEnv("ACCOUNT_AUTH_CONFIGURATION_REVIEWED", "");
    const disabled = await accountResend(request("/api/account/resend", "POST", fields));
    expect(disabled.status).toBe(503);
    expect(disabled.headers.has("set-cookie")).toBe(false);
    expect(createAccountAuthRequest).not.toHaveBeenCalled();
    vi.stubEnv("ACCOUNT_AUTH_CONFIGURATION_REVIEWED", "true");
    adapter.hasSessionCookies = true;
    const existing = await accountResend(request("/api/account/resend", "POST", fields));
    expect(existing.status).toBe(409);
    expect(existing.headers.has("set-cookie")).toBe(false);
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expect(requireAccountCaptcha).not.toHaveBeenCalled();
    expect(adapter.client.auth.resend).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  });
  it("uses email-only supported resend fields, separate CAPTCHA consumers and a fresh signup-purpose binding", async () => {
    const old = callbackCookies();
    const response = await accountResend(
      request(
        "/api/account/resend",
        "POST",
        {
          email: "  Synthetic@example.invalid  ",
          captcha: "application-token",
          auth_captcha: "hosted-auth-token",
        },
        old,
      ),
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      state: "confirmation_requested",
      message: ACCOUNT_RESEND_MESSAGE,
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("cdn-cache-control")).toBe("no-store");
    expect(order).toEqual(["claim", "captcha", "clear-auth", "resend", "finish"]);
    expect(requireAccountAttempt).toHaveBeenCalledExactlyOnceWith(
      configuration,
      "signup",
      "192.0.2.1",
      "synthetic@example.invalid",
    );
    expect(requireAccountCaptcha).toHaveBeenCalledExactlyOnceWith(
      configuration,
      "application-token",
      "account_resend",
      csrf,
      "192.0.2.1",
    );
    const input = adapter.client.auth.resend.mock.calls[0]?.[0] as unknown as {
      email: string;
      type: string;
      options: Record<string, string>;
    };
    const callback = new URL(input.options.emailRedirectTo);
    expect(adapter.client.auth.resend).toHaveBeenCalledExactlyOnceWith({
      type: "signup",
      email: "Synthetic@example.invalid",
      options: { emailRedirectTo: callback.href, captchaToken: "hosted-auth-token" },
    });
    expect(callback.origin).toBe(origin);
    expect(callback.pathname).toBe("/auth/callback");
    expect([...callback.searchParams.keys()]).toEqual(["binding"]);
    const binding = response.cookies.get(accountCookieName(configuration, "binding"))!;
    expect(binding.value).not.toBe(old[accountCookieName(configuration, "binding")]);
    expect(
      requireAccountBinding(
        binding.value,
        callback.searchParams.get("binding")!,
        parameters.flowId,
        configuration.csrfSecret,
      ),
    ).toBe("signup");
    expect(binding).toMatchObject({
      maxAge: 600,
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    });
    expect(binding.domain).toBeUndefined();
    expect(response.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
    expect(adapter.client.auth.signUp).not.toHaveBeenCalled();
    expect(adapter.client.auth.signInWithPassword).not.toHaveBeenCalled();
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
    expect(requireUnfencedAccountSession).not.toHaveBeenCalled();
    expect(discardNewAccountSession).not.toHaveBeenCalled();
  });
  it("uses the same normalized-email subject quota for signup and resend", async () => {
    const fields = {
      email: "Synthetic@example.invalid",
      captcha: "application-token",
      auth_captcha: "hosted-auth-token",
    };
    await accountSignup(
      request("/api/account/signup", "POST", { ...fields, password: "synthetic-password" }),
    );
    await accountResend(request("/api/account/resend", "POST", fields));
    expect(requireAccountAttempt).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(requireAccountAttempt).mock.calls)
      expect(call).toEqual([configuration, "signup", "192.0.2.1", "synthetic@example.invalid"]);
  });
  it("uses the exact resend acknowledgement for ordinary provider rejection without exposing details or claiming delivery", async () => {
    adapter.client.auth.resend.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "never-reflected-existing-email" },
    });
    const response = await accountResend(
      request(
        "/api/account/resend",
        "POST",
        {
          email: "synthetic@example.invalid",
          captcha: "application-token",
          auth_captcha: "hosted-auth-token",
        },
        callbackCookies(),
      ),
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      state: "confirmation_requested",
      message: ACCOUNT_RESEND_MESSAGE,
    });
    expect(adapter.clearAuthCookies).toHaveBeenCalledTimes(2);
    expect(adapter.client.auth.resend).toHaveBeenCalledOnce();
    expect(response.cookies.get(accountCookieName(configuration, "binding"))?.maxAge).toBe(600);
    expect(response.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
    expect(discardNewAccountSession).not.toHaveBeenCalled();
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
  });
  it("rejects invalid resend fields and stops before Auth on quota or application CAPTCHA denial", async () => {
    const fields = {
      email: "synthetic@example.invalid",
      captcha: "application-token",
      auth_captcha: "hosted-auth-token",
    };
    for (const input of [
      { ...fields, email: "invalid" },
      { ...fields, captcha: fields.auth_captcha },
      { ...fields, auth_captcha: "" },
    ]) {
      expect((await accountResend(request("/api/account/resend", "POST", input))).status).toBe(400);
    }
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expect(requireAccountCaptcha).not.toHaveBeenCalled();
    vi.mocked(requireAccountAttempt).mockRejectedValueOnce(new AccountRequestDenied(429));
    expect((await accountResend(request("/api/account/resend", "POST", fields))).status).toBe(429);
    expect(requireAccountCaptcha).not.toHaveBeenCalled();
    vi.mocked(requireAccountCaptcha).mockRejectedValueOnce(new AccountRequestDenied(403));
    expect((await accountResend(request("/api/account/resend", "POST", fields))).status).toBe(403);
    expect(adapter.client.auth.resend).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "treats an unexpected resend session as cleanup only (mock acknowledgement: %s)",
    async (acknowledged) => {
      adapter.client.auth.resend.mockResolvedValueOnce({
        data: { session: { access_token: "synthetic-token" } },
        error: null,
      });
      vi.mocked(discardNewAccountSession).mockResolvedValueOnce(acknowledged);
      const response = await accountResend(
        request("/api/account/resend", "POST", {
          email: "synthetic@example.invalid",
          captcha: "application-token",
          auth_captcha: "hosted-auth-token",
        }),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: "Account access could not be completed.",
        cleanup: acknowledged ? "provider_acknowledged" : "unknown",
      });
      expect(discardNewAccountSession).toHaveBeenCalledExactlyOnceWith(adapter, "synthetic-token");
      expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
      expect(adapter.client.auth.resend).toHaveBeenCalledOnce();
      expect(verifyAccountIdentity).not.toHaveBeenCalled();
      for (const suffix of ["binding", "handoff"])
        expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
    },
  );
  it.each([false, true])(
    "does not retry a lost resend reply or infer provider cleanup (mock acknowledgement: %s)",
    async (acknowledged) => {
      adapter.client.auth.resend.mockRejectedValueOnce(
        new Error("never-reflected-provider-detail"),
      );
      vi.mocked(discardNewAccountSession).mockResolvedValueOnce(acknowledged);
      const response = await accountResend(
        request("/api/account/resend", "POST", {
          email: "synthetic@example.invalid",
          captcha: "application-token",
          auth_captcha: "hosted-auth-token",
        }),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: "Account access could not be completed.",
        cleanup: "unknown",
      });
      expect(adapter.client.auth.getSession).not.toHaveBeenCalled();
      expect(discardNewAccountSession).toHaveBeenCalledExactlyOnceWith(adapter, undefined);
      expect(adapter.client.auth.resend).toHaveBeenCalledOnce();
      expect(verifyAccountIdentity).not.toHaveBeenCalled();
      for (const suffix of ["binding", "handoff"])
        expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
    },
  );
  it("writes a durable BFF fence before provider logout and expires cookies only after acknowledgement", async () => {
    const response = await accountLogout(request("/api/account/logout"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      state: "signed_out",
      sessionDenied: true,
      provider: "acknowledged",
      next: "/login",
    });
    expect(order).toEqual([
      "identity",
      "claim",
      "fence-write",
      "provider-logout",
      "clear-auth",
      "finish",
    ]);
    expect(fenceAccountSession).toHaveBeenCalledWith(configuration, identity);
    expect(revokeVerifiedAccountSession).toHaveBeenCalledWith(adapter, identity);
    for (const suffix of ["csrf", "binding", "handoff"])
      expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
  });
  it("retains credentials after committed denial with an unknown provider result, without retrying", async () => {
    vi.mocked(revokeVerifiedAccountSession).mockResolvedValueOnce(false);
    const response = await accountLogout(request("/api/account/logout"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Session access is denied, but provider logout is not confirmed.",
      sessionDenied: true,
      provider: "unknown",
    });
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(revokeVerifiedAccountSession).toHaveBeenCalledOnce();
  });
  it("does not call provider logout or claim durable denial when the fence acknowledgement is lost", async () => {
    vi.mocked(fenceAccountSession).mockRejectedValueOnce(new AccountRequestDenied(503));
    const response = await accountLogout(request("/api/account/logout"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Account access is unavailable." });
    expect(revokeVerifiedAccountSession).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  });
  it("reports a thrown provider logout as unknown after durable denial and retains cleanup credentials", async () => {
    vi.mocked(revokeVerifiedAccountSession).mockRejectedValueOnce(
      new Error("never-reflected-provider-detail"),
    );
    const response = await accountLogout(
      request("/api/account/logout", "POST", {}, callbackCookies()),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Session access is denied, but provider logout is not confirmed.",
      sessionDenied: true,
      provider: "unknown",
    });
    expect(order).toEqual(["identity", "claim", "fence-write", "finish"]);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
    expect(revokeVerifiedAccountSession).toHaveBeenCalledOnce();
  });
  it("denies logout before abuse, fence and provider calls when signed/live identity cannot be verified", async () => {
    vi.mocked(verifyAccountIdentity).mockRejectedValueOnce(new AccountRequestDenied(401));
    const response = await accountLogout(
      request("/api/account/logout", "POST", {}, callbackCookies()),
    );
    expect(response.status).toBe(401);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(requireAccountAttempt).not.toHaveBeenCalled();
    expect(fenceAccountSession).not.toHaveBeenCalled();
    expect(revokeVerifiedAccountSession).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  });
  it("accepts only the supported s256 Google destination and replaces binding while expiring an old handoff", async () => {
    adapter.client.auth.signInWithOAuth.mockImplementationOnce(async (input) => {
      if (!input.options?.redirectTo) throw new Error("Synthetic redirect missing");
      const callback = new URL(input.options.redirectTo);
      callback.searchParams.set("sb_flow_id", parameters.flowId);
      const destination = new URL("/auth/v1/authorize", configuration.supabaseUrl);
      destination.searchParams.set("provider", "google");
      destination.searchParams.set("redirect_to", callback.href);
      destination.searchParams.set("code_challenge", "c".repeat(43));
      destination.searchParams.set("code_challenge_method", "s256");
      return { data: { url: destination.href, flowId: parameters.flowId }, error: null };
    });
    const response = await accountGoogle(
      request("/api/account/google", "POST", { captcha: "application-token" }, callbackCookies()),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { state: string; url: string };
    expect(body.state).toBe("provider_redirect");
    const destination = new URL(body.url);
    const callback = new URL(destination.searchParams.get("redirect_to")!);
    expect(destination.origin).toBe(configuration.supabaseUrl);
    expect(destination.searchParams.get("code_challenge_method")).toBe("s256");
    expect(callback.origin).toBe(origin);
    expect(callback.pathname).toBe("/auth/callback");
    expect(callback.searchParams.get("sb_flow_id")).toBe(parameters.flowId);
    const binding = response.cookies.get(accountCookieName(configuration, "binding"))!;
    expect(
      requireAccountBinding(
        binding.value,
        callback.searchParams.get("binding")!,
        parameters.flowId,
        configuration.csrfSecret,
      ),
    ).toBe("google");
    expect(response.cookies.get(accountCookieName(configuration, "handoff"))?.maxAge).toBe(0);
    expect(order).toEqual(["claim", "captcha", "clear-auth", "finish"]);
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
  });
  it("preserves unrelated callback cookies on Google CAPTCHA failure before preparation", async () => {
    vi.mocked(requireAccountCaptcha).mockRejectedValueOnce(new AccountRequestDenied(403));
    const response = await accountGoogle(
      request("/api/account/google", "POST", { captcha: "application-token" }, callbackCookies()),
    );
    expect(response.status).toBe(403);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(adapter.client.auth.signInWithOAuth).not.toHaveBeenCalled();
    expect(adapter.clearAuthCookies).not.toHaveBeenCalled();
  });
  it("requests only Google with explicit redirects and rejects a plain PKCE challenge", async () => {
    adapter.client.auth.signInWithOAuth.mockImplementationOnce(async (input) => {
      if (!input.options?.redirectTo) throw new Error("Synthetic redirect missing");
      const callback = new URL(input.options.redirectTo);
      callback.searchParams.set("sb_flow_id", parameters.flowId);
      const destination = new URL("/auth/v1/authorize", configuration.supabaseUrl);
      destination.searchParams.set("provider", "google");
      destination.searchParams.set("redirect_to", callback.href);
      destination.searchParams.set("code_challenge", "c".repeat(43));
      destination.searchParams.set("code_challenge_method", "plain");
      return { data: { url: destination.href, flowId: parameters.flowId }, error: null };
    });
    const response = await accountGoogle(
      request("/api/account/google", "POST", { captcha: "application-token" }, callbackCookies()),
    );
    expect(response.status).toBe(403);
    expect(adapter.client.auth.signInWithOAuth).toHaveBeenCalledOnce();
    expect(adapter.client.auth.signInWithOAuth.mock.calls[0]?.[0]).toMatchObject({
      provider: "google",
      options: { skipBrowserRedirect: true },
    });
    for (const suffix of ["binding", "handoff"])
      expect(response.cookies.get(accountCookieName(configuration, suffix))?.maxAge).toBe(0);
    expect(adapter.clearAuthCookies).toHaveBeenCalledTimes(2);
    expect(verifyAccountIdentity).not.toHaveBeenCalled();
  });
});
