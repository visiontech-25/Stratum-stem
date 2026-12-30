import { afterEach, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { projectRuntimeEnvironment, runtimeEnvironment } from "./runtime-environment";
import reviews from "./runtime-reviews.json";

afterEach(() => vi.unstubAllEnvs());

it("supplies capability connections from shared settings while preserving independent SQL credentials", () => {
  const source = {
    APP_ORIGIN: "https://admin.example.invalid",
    PUBLIC_SITE_URL: "https://public.example.invalid",
    SUPABASE_URL: "https://auth.example.invalid",
    SUPABASE_PUBLISHABLE_KEY: "synthetic-public-key",
    CUSTOMER_DATABASE_PASSWORD: "synthetic-restricted-password",
    CUSTOMER_APP_ORIGIN: "https://stale.example.invalid",
  };
  const result = projectRuntimeEnvironment(source, {});
  expect(result.CUSTOMER_APP_ORIGIN).toBe(source.PUBLIC_SITE_URL);
  expect(result.CREDENTIAL_BACKEND_ORIGIN).toBe(source.APP_ORIGIN);
  expect(result.PAYSTACK_CHECKOUT_SUPABASE_PUBLISHABLE_KEY).toBe(source.SUPABASE_PUBLISHABLE_KEY);
  expect(result.CUSTOMER_DATABASE_PASSWORD).toBe(source.CUSTOMER_DATABASE_PASSWORD);
  expect(source.CUSTOMER_APP_ORIGIN).toBe("https://stale.example.invalid");
  expect(
    projectRuntimeEnvironment({ CUSTOMER_APP_ORIGIN: source.CUSTOMER_APP_ORIGIN }, {})
      .CUSTOMER_APP_ORIGIN,
  ).toBeUndefined();
});

it("declares every operator script review in the versioned configuration", async () => {
  for (const script of ["dispatch-billing.mjs", "dispatch-cache.mjs", "probe-health.mjs"]) {
    const source = await readFile(new URL(`../../scripts/${script}`, import.meta.url), "utf8");
    for (const name of new Set(source.match(/\b[A-Z][A-Z0-9_]*_REVIEWED\b/g) ?? []))
      expect(reviews, `${script}: ${name}`).toHaveProperty(name, expect.any(Boolean));
  }
});

it("keeps private values/descriptors intact and gives versioned decisions authority over legacy switches", () => {
  const readPrivate = vi.fn(() => "synthetic-private-value");
  const source = {
    STAFF_AUTH_SCHEMA_REVIEWED: "true",
    UNDECLARED_REVIEWED: "true",
    APP_ORIGIN: "https://example.invalid",
  };
  Object.defineProperty(source, "PRIVATE_VALUE", { get: readPrivate, enumerable: true });
  const result = projectRuntimeEnvironment(source, { STAFF_AUTH_SCHEMA_REVIEWED: false });
  expect(result.STAFF_AUTH_SCHEMA_REVIEWED).toBe("false");
  expect(result.UNDECLARED_REVIEWED).toBeUndefined();
  expect(result.APP_ORIGIN).toBe(source.APP_ORIGIN);
  expect(readPrivate).not.toHaveBeenCalled();
  expect(result.PRIVATE_VALUE).toBe("synthetic-private-value");
  expect(source.STAFF_AUTH_SCHEMA_REVIEWED).toBe("true");
});

it("rejects malformed policy names or nonboolean decisions", () => {
  expect(() => projectRuntimeEnvironment({}, { PRIVATE_KEY: true })).toThrow("Invalid versioned");
  expect(() =>
    projectRuntimeEnvironment({}, { STAFF_AUTH_SCHEMA_REVIEWED: "true" as unknown as boolean }),
  ).toThrow("Invalid versioned");
});

it("limits staff acceptance to the opted-in dev listener and staff credentials", () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NETLIFY", undefined);
  vi.stubEnv("CI", undefined);
  vi.stubEnv("STRATUM_LOCAL_AUTH", "staff");
  vi.stubEnv("ADMIN_RUNTIME_MODEL", "isolated");
  vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:3001");
  vi.stubEnv("PORT", "3001");
  vi.stubEnv("__NEXT_PRIVATE_ORIGIN", "http://127.0.0.1:3001");
  vi.stubEnv("BILLING_BREVO_API_KEY", "synthetic");
  const preview = runtimeEnvironment();
  expect(preview.STAFF_PAGE_ADMISSION_REVIEWED).toBe("true");
  expect(preview.BILLING_BREVO_API_KEY).toBeUndefined();
  expect(
    Object.keys(preview).filter((k) => k.endsWith("_REVIEWED") && preview[k] === "true"),
  ).toHaveLength(9);
  for (const [key, value] of [
    ["CI", "true"],
    ["NETLIFY", "true"],
    ["NODE_ENV", "production"],
    ["__NEXT_PRIVATE_ORIGIN", "http://localhost:3001"],
    ["STRATUM_LOCAL_AUTH", "customer"],
  ]) {
    const previous = process.env[key];
    vi.stubEnv(key, value);
    expect(runtimeEnvironment().STAFF_PAGE_ADMISSION_REVIEWED).toBe(
      String(reviews.STAFF_PAGE_ADMISSION_REVIEWED),
    );
    vi.stubEnv(key, previous);
  }
});

it("uses the versioned policy in normal application runtimes rather than environment review switches", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("STAFF_AUTH_SCHEMA_REVIEWED", reviews.STAFF_AUTH_SCHEMA_REVIEWED ? "false" : "true");
  expect(runtimeEnvironment().STAFF_AUTH_SCHEMA_REVIEWED).toBe(
    String(reviews.STAFF_AUTH_SCHEMA_REVIEWED),
  );
});
