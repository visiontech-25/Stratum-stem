import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("./account-runtime-configuration", () => ({ readAccountRuntimeConfiguration: vi.fn() }));
vi.mock("./account-recovery-configuration", () => ({ accountRecoveryConfiguration: vi.fn() }));
import { readAccountRuntimeConfiguration } from "./account-runtime-configuration";
import {
  accountInitiationDocument,
  accountInitiationPresentation,
  ACCOUNT_INITIATION_DOCUMENT_HEADER,
  ACCOUNT_INITIATION_PATH_HEADER,
} from "./account-initiation-presentation";
import { publicDocumentHeaders } from "./security-headers";
import type { AccountRuntimeConfiguration } from "./account-runtime-configuration";

const origin = "https://public.example";
const nonce = "n".repeat(32);
const environment = { ACCOUNT_INITIATION_PRESENTATION_REVIEWED: "true", NODE_ENV: "production" };
function navigation(path = "/register") {
  return new Headers({
    host: "public.example",
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "x-nonce": nonce,
    [ACCOUNT_INITIATION_DOCUMENT_HEADER]: nonce,
    [ACCOUNT_INITIATION_PATH_HEADER]: path,
    "Content-Security-Policy": publicDocumentHeaders(nonce, false, true)["Content-Security-Policy"],
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  const configuration: AccountRuntimeConfiguration = {
    state: "enabled",
    appOrigin: origin,
    supabaseUrl: "https://project.supabase.co",
    publishableKey: "synthetic-publishable-key",
    csrfSecret: "c".repeat(64),
    rateLimitUrl: "https://synthetic.upstash.io/",
    rateLimitToken: "r".repeat(24),
    abuseNamespace: "synthetic-account",
    networkHeader: "x-real-ip",
    turnstileSecret: "t".repeat(24),
    turnstileSiteKey: "s".repeat(24),
    secureCookies: true,
  };
  vi.mocked(readAccountRuntimeConfiguration).mockReturnValue(configuration);
});
describe("registration document security (synthetic configuration)", () => {
  it.each(["/login", "/register"])(
    "admits a reviewed full document for %s without identity operations",
    (path) => {
      expect(
        accountInitiationDocument(
          new Request(`${origin}${path}`, { headers: navigation(path) }),
          environment,
        ),
      ).toBe(true);
      expect(accountInitiationPresentation(navigation(path), environment, path)).toEqual({
        state: "ready",
        origins: { appOrigin: origin, supabaseOrigin: "https://project.supabase.co" },
        policy: { reviewed: true, nonce },
      });
    },
  );
  it("requires the exact preview policy, including the nonce and CAPTCHA origin", () => {
    const headers = navigation();
    const policy = headers.get("Content-Security-Policy")!;
    expect(policy).toContain(
      "frame-ancestors 'self' https://aistudio.google.com https://*.google.com",
    );
    expect(policy).toContain("frame-src https://challenges.cloudflare.com");
    headers.set("Content-Security-Policy", policy.replace(nonce, "x".repeat(32)));
    expect(accountInitiationPresentation(headers, environment, "/register").state).toBe("disabled");
  });
  it("does not make missing setup ready", () => {
    expect(accountInitiationPresentation(navigation(), {}, "/register")).toEqual({
      state: "disabled",
    });
    expect(
      accountInitiationDocument(new Request(`${origin}/register`, { headers: navigation() }), {}),
    ).toBe(false);
  });
  it.each([
    "x-nonce",
    ACCOUNT_INITIATION_DOCUMENT_HEADER,
    ACCOUNT_INITIATION_PATH_HEADER,
    "Content-Security-Policy",
    "host",
    "sec-fetch-dest",
    "sec-fetch-mode",
  ])("rejects a missing document binding %s", (header) => {
    const headers = navigation();
    headers.delete(header);
    expect(accountInitiationPresentation(headers, environment, "/register")).toEqual({
      state: "disabled",
    });
  });
  it("rejects prefetch, POST, foreign hosts, search parameters and mismatched registration paths", () => {
    const prefetch = navigation();
    prefetch.set("sec-fetch-dest", "empty");
    prefetch.set("sec-fetch-mode", "cors");
    for (const request of [
      new Request(`${origin}/register`, { headers: prefetch }),
      new Request(`${origin}/register`, { method: "POST", headers: navigation() }),
      new Request("https://other.example/register", { headers: navigation() }),
      new Request(`${origin}/register?next=evil`, { headers: navigation() }),
    ])
      expect(accountInitiationDocument(request, environment)).toBe(false);
    expect(accountInitiationPresentation(navigation("/login"), environment, "/register")).toEqual({
      state: "disabled",
    });
  });
});
