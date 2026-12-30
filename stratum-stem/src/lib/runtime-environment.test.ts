import { afterEach, expect, it, vi } from "vitest";
import { projectRuntimeEnvironment, runtimeEnvironment } from "./runtime-environment";
import reviews from "./runtime-reviews.json";

afterEach(() => vi.unstubAllEnvs());

it("uses one admin origin for every forwarding operation without changing ingress keys", () => {
  const result = projectRuntimeEnvironment(
    {
      ADMIN_API_ORIGIN: "https://admin.example.invalid",
      ACCOUNT_PAYMENT_BACKEND_ORIGIN: "https://stale.example.invalid",
      ACCOUNT_PAYMENT_INGRESS_KEY: "synthetic-ingress-key",
    },
    {},
  );
  expect(result.ACCOUNT_PAYMENT_BACKEND_ORIGIN).toBe("https://admin.example.invalid");
  expect(result.INQUIRY_BACKEND_ORIGIN).toBe("https://admin.example.invalid");
  expect(result.ACCOUNT_PAYMENT_INGRESS_KEY).toBe("synthetic-ingress-key");
  expect(
    projectRuntimeEnvironment(
      { ACCOUNT_PAYMENT_BACKEND_ORIGIN: "https://stale.example.invalid" },
      {},
    ).ACCOUNT_PAYMENT_BACKEND_ORIGIN,
  ).toBeUndefined();
});

it("keeps private values/descriptors intact and gives versioned decisions authority over legacy switches", () => {
  const readPrivate = vi.fn(() => "synthetic-private-value");
  const source = {
    ACCOUNT_AUTH_CONFIGURATION_REVIEWED: "true",
    UNDECLARED_REVIEWED: "true",
    NEXT_PUBLIC_APP_ORIGIN: "https://example.invalid",
  };
  Object.defineProperty(source, "PRIVATE_VALUE", { get: readPrivate, enumerable: true });
  const result = projectRuntimeEnvironment(source, { ACCOUNT_AUTH_CONFIGURATION_REVIEWED: false });
  expect(result.ACCOUNT_AUTH_CONFIGURATION_REVIEWED).toBe("false");
  expect(result.UNDECLARED_REVIEWED).toBeUndefined();
  expect(result.NEXT_PUBLIC_APP_ORIGIN).toBe(source.NEXT_PUBLIC_APP_ORIGIN);
  expect(readPrivate).not.toHaveBeenCalled();
  expect(result.PRIVATE_VALUE).toBe("synthetic-private-value");
  expect(source.ACCOUNT_AUTH_CONFIGURATION_REVIEWED).toBe("true");
});

it("rejects malformed policy names or nonboolean decisions", () => {
  expect(() => projectRuntimeEnvironment({}, { PRIVATE_KEY: true })).toThrow("Invalid versioned");
  expect(() =>
    projectRuntimeEnvironment(
      {},
      { ACCOUNT_AUTH_CONFIGURATION_REVIEWED: "true" as unknown as boolean },
    ),
  ).toThrow("Invalid versioned");
});

it("limits customer acceptance to the opted-in dev listener and auth credentials", () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NETLIFY", undefined);
  vi.stubEnv("CI", undefined);
  vi.stubEnv("STRATUM_LOCAL_AUTH", "customer");
  vi.stubEnv("ACCOUNT_TRUSTED_NETWORK_HEADER", "x-real-ip");
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "http://127.0.0.1:3000");
  vi.stubEnv("PORT", "3000");
  vi.stubEnv("__NEXT_PRIVATE_ORIGIN", "http://127.0.0.1:3000");
  vi.stubEnv("INQUIRY_INGRESS_KEY", "synthetic");
  vi.stubEnv("PUBLIC_MEDIA_IMAGE_HOSTS", "cdn.example.invalid");
  const preview = runtimeEnvironment();
  expect(preview.PUBLIC_MEDIA_IMAGE_HOSTS).toBe("cdn.example.invalid");
  expect(preview.INQUIRY_INGRESS_KEY).toBeUndefined();
  const active = Object.keys(preview).filter(
    (k) => k.endsWith("_REVIEWED") && preview[k] === "true",
  );
  expect(active.sort()).toEqual(
    [
      "ACCOUNT_AUTH_CONFIGURATION",
      "ACCOUNT_SIGNED_IDENTITY",
      "ACCOUNT_PKCE_REDIRECTS",
      "ACCOUNT_TURNSTILE",
      "ACCOUNT_ABUSE_CONTROLS",
      "ACCOUNT_NETWORK_INGRESS",
      "ACCOUNT_AUTH_REVOCATION",
      "ACCOUNT_SESSION_FENCES",
      "ACCOUNT_INITIATION_PRESENTATION",
      "PUBLIC_PLAN_PROJECTION",
      "PUBLIC_PLAN_PRESENTATION",
      "PUBLIC_CONTACT_SETTINGS_PROJECTION",
      "PUBLIC_CONTACT_SETTINGS_PRESENTATION",
      "PUBLIC_CONTENT_READ",
      "PUBLIC_CONTENT_SQL",
      "PUBLIC_PORTFOLIO_MEDIA_SQL",
      "PUBLIC_FAQ_PROJECTION",
      "PUBLIC_FAQ_PRESENTATION",
      "PUBLIC_LEGAL_PROJECTION",
      "PUBLIC_LEGAL_PRESENTATION",
      "PUBLIC_LEGAL_HISTORY",
      "PUBLIC_MEDIA_PROJECTION",
      "PUBLIC_MEDIA_PRIVACY_CSP",
      "PUBLIC_MEDIA_IDENTITIES_SQL",
      "PUBLIC_TEAM_PROJECTION",
      "PUBLIC_TEAM_PRIVACY_CSP",
    ]
      .map((name) => `${name}_REVIEWED`)
      .sort(),
  );
  for (const [key, value] of [
    ["CI", "true"],
    ["NETLIFY", "true"],
    ["NODE_ENV", "production"],
    ["__NEXT_PRIVATE_ORIGIN", "http://localhost:3000"],
    ["STRATUM_LOCAL_AUTH", "staff"],
    ["ACCOUNT_TRUSTED_NETWORK_HEADER", "cf-connecting-ip"],
  ]) {
    const previous = process.env[key];
    vi.stubEnv(key, value);
    expect(runtimeEnvironment().ACCOUNT_INITIATION_PRESENTATION_REVIEWED).toBe(
      String(reviews.ACCOUNT_INITIATION_PRESENTATION_REVIEWED),
    );
    vi.stubEnv(key, previous);
  }
});

it("uses the versioned policy in normal application runtimes rather than environment review switches", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv(
    "ACCOUNT_AUTH_CONFIGURATION_REVIEWED",
    reviews.ACCOUNT_AUTH_CONFIGURATION_REVIEWED ? "false" : "true",
  );
  expect(runtimeEnvironment().ACCOUNT_AUTH_CONFIGURATION_REVIEWED).toBe(
    String(reviews.ACCOUNT_AUTH_CONFIGURATION_REVIEWED),
  );
});
