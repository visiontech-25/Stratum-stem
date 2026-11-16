import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ACCOUNT_REVIEW_GATES } from "./account-runtime-configuration";

vi.mock("server-only", () => ({}));
vi.mock("./account-auth-handlers", () => ({
  accountPassword: vi.fn(),
  accountSignup: vi.fn(),
  accountResend: vi.fn(),
  accountGoogle: vi.fn(),
  accountLogout: vi.fn(),
  accountCallback: vi.fn(),
  accountCallbackStage: vi.fn(),
}));
import * as handlers from "./account-auth-handlers";
import * as password from "../app/api/account/password/route";
import * as signup from "../app/api/account/signup/route";
import * as resend from "../app/api/account/resend/route";
import * as google from "../app/api/account/google/route";
import * as logout from "../app/api/account/logout/route";
import * as csrf from "../app/api/account/csrf/route";
import * as callback from "../app/auth/callback/route";

const origin = "https://public.example";
function configure() {
  const values = {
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
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
  for (const key of ACCOUNT_REVIEW_GATES) vi.stubEnv(key, "true");
}
function request(path: string, method: string, host = "public.example", site?: string) {
  return new NextRequest(new URL(path, origin), {
    method,
    headers: { host, ...(site ? { "sec-fetch-site": site } : {}) },
  });
}
const postRoutes = [password, signup, resend, google, logout];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe("fixed public account route boundaries (mocked Auth; execution deferred)", () => {
  it("wires only the intended allowed handlers and dynamic Node source", () => {
    expect(password.POST).toBe(handlers.accountPassword);
    expect(signup.POST).toBe(handlers.accountSignup);
    expect(resend.POST).toBe(handlers.accountResend);
    expect(google.POST).toBe(handlers.accountGoogle);
    expect(logout.POST).toBe(handlers.accountLogout);
    expect(callback.GET).toBe(handlers.accountCallbackStage);
    expect(callback.POST).toBe(handlers.accountCallback);
    for (const route of [...postRoutes, csrf, callback]) {
      expect(route.runtime).toBe("nodejs");
      expect(route.dynamic).toBe("force-dynamic");
      expect(route.revalidate).toBe(0);
    }
  });
  it("rejects unsupported methods with no cookie, provider request or wildcard CORS", async () => {
    configure();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const cases = [
      ...postRoutes.map((route) => ({
        route,
        methods: ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"] as const,
        allow: "POST",
      })),
      {
        route: csrf,
        methods: ["POST", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"] as const,
        allow: "GET",
      },
      {
        route: callback,
        methods: ["HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"] as const,
        allow: "GET, POST",
      },
    ];
    for (const { route, methods, allow } of cases) {
      for (const method of methods) {
        const reject = route[method as "HEAD"];
        const response = await reject(request("/auth/callback?code=not-reflected", method));
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe(allow);
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(response.headers.get("cdn-cache-control")).toBe("no-store");
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(response.headers.has("access-control-allow-origin")).toBe(false);
        if (method === "HEAD") {
          expect(response.body).toBeNull();
          expect(await response.text()).toBe("");
        } else
          expect(await response.json()).toEqual({
            error: "This account request could not be accepted.",
          });
      }
    }
    expect(fetch).not.toHaveBeenCalled();
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });
  it("fails closed when disabled and rejects a wrong raw Host", async () => {
    configure();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const routes = [
      { route: callback, path: "/auth/callback" },
      { route: resend, path: "/api/account/resend" },
    ];
    vi.stubEnv("ACCOUNT_AUTH_CONFIGURATION_REVIEWED", "");
    for (const { route, path } of routes) {
      const disabled = await route.HEAD(request(path, "HEAD"));
      expect(disabled.status).toBe(503);
      expect(disabled.body).toBeNull();
      expect(disabled.headers.has("set-cookie")).toBe(false);
      expect(disabled.headers.has("allow")).toBe(false);
      expect(disabled.headers.get("cache-control")).toContain("no-store");
    }
    vi.stubEnv("ACCOUNT_AUTH_CONFIGURATION_REVIEWED", "true");
    for (const { route, path } of routes) {
      const wrongHost = await route.OPTIONS(request(path, "OPTIONS", "hostile.example"));
      expect(wrongHost.status).toBe(403);
      expect(wrongHost.headers.has("allow")).toBe(false);
      expect(wrongHost.headers.has("set-cookie")).toBe(false);
      expect(wrongHost.headers.get("cache-control")).toContain("no-store");
    }
    expect(fetch).not.toHaveBeenCalled();
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });
  it("prepares signed host-only CSRF without any provider or store call", async () => {
    configure();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const response = await csrf.GET(
      request("/api/account/csrf", "GET", "public.example", "same-origin"),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.csrf).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    expect(body.captchaBinding).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(body).sort()).toEqual(["captchaBinding", "captchaSiteKey", "csrf"]);
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toContain("__Host-stratum-account-csrf=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(cookie.toLowerCase()).not.toContain("domain=");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not prepare CSRF for a hostile cross-site GET", async () => {
    configure();
    const response = await csrf.GET(
      request("/api/account/csrf", "GET", "public.example", "cross-site"),
    );
    expect(response.status).toBe(403);
    expect(response.headers.has("set-cookie")).toBe(false);
  });
});
