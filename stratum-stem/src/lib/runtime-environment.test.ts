import { afterEach, expect, it, vi } from "vitest";
import { projectRuntimeEnvironment, runtimeEnvironment } from "./runtime-environment";
import reviews from "./runtime-reviews.json";

afterEach(() => vi.unstubAllEnvs());

it("uses one admin origin for every forwarding operation without changing ingress keys", () => {
  const result = projectRuntimeEnvironment({
    ADMIN_API_ORIGIN: "https://admin.example.invalid",
    ACCOUNT_PAYMENT_BACKEND_ORIGIN: "https://stale.example.invalid",
    ACCOUNT_PAYMENT_INGRESS_KEY: "synthetic-ingress-key",
  }, {});
  expect(result.ACCOUNT_PAYMENT_BACKEND_ORIGIN).toBe("https://admin.example.invalid");
  expect(result.INQUIRY_BACKEND_ORIGIN).toBe("https://admin.example.invalid");
  expect(result.ACCOUNT_PAYMENT_INGRESS_KEY).toBe("synthetic-ingress-key");
  expect(projectRuntimeEnvironment({ACCOUNT_PAYMENT_BACKEND_ORIGIN: "https://stale.example.invalid"}, {}).ACCOUNT_PAYMENT_BACKEND_ORIGIN).toBeUndefined();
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
