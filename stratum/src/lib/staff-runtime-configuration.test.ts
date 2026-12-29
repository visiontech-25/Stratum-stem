import { describe, expect, it } from "vitest";
import { ConfigurationError } from "./configuration";
import { readStaffRuntimeConfiguration } from "./staff-runtime-configuration";

// Synthetic parser inputs only: no environment loading, network, certificate or role proof.
const reviewGates = [
  "STAFF_AUTH_SCHEMA_REVIEWED",
  "STAFF_AUTH_ISSUANCE_REVIEWED",
  "STAFF_SIGNED_MFA_PROVENANCE_REVIEWED",
  "STAFF_AUTH_DISPATCH_REVIEWED",
  "STAFF_OAUTH_COMPLETION_REVIEWED",
  "STAFF_TLS_ISOLATION_REVIEWED",
  "STAFF_ABUSE_CONTROLS_REVIEWED",
  "STAFF_AUTH_REVOCATION_REVIEWED",
] as const;
type Environment = Record<string, string | undefined>;

function databaseUrl(username = "synthetic_runtime") {
  const url = new URL("postgresql://database.example.invalid/synthetic_database");
  url.username = username;
  url.password = "synthetic-not-a-credential";
  return url.href;
}

function configured(overrides: Environment = {}): Environment {
  return {
    APP_ORIGIN: "https://private.example.invalid",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_" + "p".repeat(24),
    ...Object.fromEntries(reviewGates.map((field) => [field, "true"])),
    STAFF_CSRF_SECRET: "s".repeat(64),
    STAFF_TURNSTILE_SITE_KEY: "synthetic-site-key-00000",
    STAFF_DATABASE_URL: databaseUrl(),
    STAFF_DATABASE_CA_PEM: "-----BEGIN CERTIFICATE-----\nSYNTHETIC-NOT-A-CERTIFICATE",
    STAFF_RATE_LIMIT_REST_URL: "https://synthetic.upstash.io",
    STAFF_RATE_LIMIT_REST_TOKEN: "t".repeat(40),
    ...overrides,
  };
}

function expectFieldError(environment: Environment, field: string) {
  let caught: unknown;
  try {
    readStaffRuntimeConfiguration(environment);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ConfigurationError);
  expect((caught as Error).name).toBe("ConfigurationError");
  expect((caught as Error).message).toBe(
    `Invalid foundation configuration: check ${field}. Values are withheld; authentication remains disabled.`,
  );
}

describe("private runtime configuration (synthetic parser source; execution deferred)", () => {
  it("requires the public CAPTCHA widget key after runtime reviews", () => {
    for (const value of [undefined, "", "short", " invalid-site-key-00000", "x".repeat(129)])
      expectFieldError(configured({ STAFF_TURNSTILE_SITE_KEY: value }), "STAFF_TURNSTILE_SITE_KEY");
  });
  it("stays disabled for blank foundation even with all review gates set", () => {
    const environment = Object.fromEntries(reviewGates.map((field) => [field, "true"]));
    expect(readStaffRuntimeConfiguration({})).toEqual({ state: "disabled" });
    expect(readStaffRuntimeConfiguration(environment)).toEqual({ state: "disabled" });
    expect(
      readStaffRuntimeConfiguration({
        ...environment,
        APP_ORIGIN: " ",
        SUPABASE_URL: " ",
        SUPABASE_PUBLISHABLE_KEY: " ",
      }),
    ).toEqual({ state: "disabled" });
  });

  it.each(reviewGates)("requires exact true for independent gate %s", (field) => {
    for (const value of [undefined, "", "false", "TRUE", "True", "1", " true", "true "]) {
      expect(readStaffRuntimeConfiguration(configured({ [field]: value }))).toEqual({
        state: "disabled",
      });
    }
  });

  it("does not inspect operational credentials while an independent gate is missing", () => {
    const environment = configured({ STAFF_AUTH_SCHEMA_REVIEWED: undefined });
    for (const field of [
      "STAFF_CSRF_SECRET",
      "STAFF_DATABASE_URL",
      "STAFF_DATABASE_CA_PEM",
      "STAFF_RATE_LIMIT_REST_URL",
      "STAFF_RATE_LIMIT_REST_TOKEN",
    ]) {
      Object.defineProperty(environment, field, {
        get() {
          throw new Error("Disabled configuration must not inspect this field");
        },
      });
    }
    expect(readStaffRuntimeConfiguration(environment)).toEqual({ state: "disabled" });
  });

  it("validates partial or invalid foundation before the operational gates", () => {
    expectFieldError(
      { APP_ORIGIN: "https://private.example.invalid" },
      "SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY",
    );
    expectFieldError(
      configured({
        APP_ORIGIN: "https://private.example.invalid/login",
        STAFF_AUTH_SCHEMA_REVIEWED: "",
      }),
      "APP_ORIGIN",
    );
    expectFieldError(
      configured({
        SUPABASE_PUBLISHABLE_KEY: "sb_secret_" + "q".repeat(24),
        STAFF_AUTH_SCHEMA_REVIEWED: "",
      }),
      "SUPABASE_PUBLISHABLE_KEY",
    );
  });

  it("returns only named server configuration without passing unrelated environment fields", () => {
    const environment = configured({
      UNRELATED_PRIVATE_VALUE: "synthetic-unrelated",
      PUBLIC_AUTH_ENABLED: "true",
    });
    const result = readStaffRuntimeConfiguration(environment);
    expect(Object.keys(result).sort()).toEqual(
      [
        "state",
        "appOrigin",
        "supabaseUrl",
        "publishableKey",
        "csrfSecret",
        "databaseUrl",
        "databaseCa",
        "databaseHostname",
        "rateLimitUrl",
        "rateLimitToken",
        "secureCookies",
      ].sort(),
    );
    expect(result).toEqual({
      state: "enabled",
      appOrigin: environment.APP_ORIGIN,
      supabaseUrl: environment.SUPABASE_URL,
      publishableKey: environment.SUPABASE_PUBLISHABLE_KEY,
      csrfSecret: environment.STAFF_CSRF_SECRET,
      databaseUrl: environment.STAFF_DATABASE_URL,
      databaseCa: environment.STAFF_DATABASE_CA_PEM,
      databaseHostname: "database.example.invalid",
      rateLimitUrl: environment.STAFF_RATE_LIMIT_REST_URL,
      rateLimitToken: environment.STAFF_RATE_LIMIT_REST_TOKEN,
      secureCookies: true,
    });
    // Parser acceptance is not issuance, role isolation, certificate validity or activation evidence.
  });

  it("derives cookie security from the validated origin rather than a browser or unrelated flag", () => {
    for (const appOrigin of [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://[::1]:3000",
    ]) {
      expect(
        readStaffRuntimeConfiguration(
          configured({ APP_ORIGIN: appOrigin, SECURE_COOKIES: "true" }),
        ),
      ).toMatchObject({ state: "enabled", appOrigin, secureCookies: false });
    }
    expect(readStaffRuntimeConfiguration(configured({ SECURE_COOKIES: "false" }))).toMatchObject({
      state: "enabled",
      secureCookies: true,
    });
  });

  it("rejects rate-limit URLs outside the exact HTTPS endpoint shape", () => {
    for (const value of [
      undefined,
      "",
      "not-a-url",
      "http://synthetic.upstash.io",
      "https://upstash.io",
      "https://synthetic.upstash.io.hostile.invalid",
      "https://syntheticupstash.io",
      "https://synthetic.upstash.io:8443",
      "https://user:synthetic@synthetic.upstash.io",
      "https://synthetic.upstash.io/path",
      "https://synthetic.upstash.io?key=synthetic",
      "https://synthetic.upstash.io#synthetic",
    ])
      expectFieldError(
        configured({ STAFF_RATE_LIMIT_REST_URL: value }),
        "STAFF_RATE_LIMIT_REST_URL",
      );
    expect(
      readStaffRuntimeConfiguration(
        configured({ STAFF_RATE_LIMIT_REST_URL: "https://synthetic.upstash.io/" }),
      ),
    ).toMatchObject({ state: "enabled" });
  });

  it("bounds rate-limit token syntax without trimming or diagnostics containing values", () => {
    for (const value of [
      undefined,
      "",
      "t".repeat(19),
      "t".repeat(4097),
      " " + "t".repeat(20),
      "t".repeat(20) + " ",
      "t".repeat(20) + ".",
      "t".repeat(20) + "\n",
    ]) {
      expectFieldError(
        configured({ STAFF_RATE_LIMIT_REST_TOKEN: value }),
        "STAFF_RATE_LIMIT_REST_TOKEN",
      );
    }
    for (const value of ["t".repeat(20), "t".repeat(4096), "A0_=-".repeat(4)]) {
      expect(
        readStaffRuntimeConfiguration(configured({ STAFF_RATE_LIMIT_REST_TOKEN: value })),
      ).toMatchObject({ state: "enabled" });
    }
  });

  it("bounds CSRF secret syntax independently from the rate-limit credential", () => {
    for (const value of [
      undefined,
      "",
      "s".repeat(42),
      "s".repeat(129),
      " " + "s".repeat(43),
      "s".repeat(43) + "=",
      "s".repeat(43) + "\n",
    ]) {
      expectFieldError(configured({ STAFF_CSRF_SECRET: value }), "STAFF_CSRF_SECRET");
    }
    for (const value of ["s".repeat(43), "s".repeat(128), "A0_-".repeat(11)]) {
      expect(readStaffRuntimeConfiguration(configured({ STAFF_CSRF_SECRET: value }))).toMatchObject(
        { state: "enabled" },
      );
    }
  });

  it("requires the configured CA marker but does not claim certificate validity or TLS", () => {
    for (const value of [
      undefined,
      "",
      "synthetic",
      "-----BEGIN PRIVATE KEY-----",
      "-----begin certificate-----",
    ]) {
      expectFieldError(configured({ STAFF_DATABASE_CA_PEM: value }), "STAFF_DATABASE_CA_PEM");
    }
    expect(
      readStaffRuntimeConfiguration(
        configured({ STAFF_DATABASE_CA_PEM: "-----BEGIN CERTIFICATE-----" }),
      ),
    ).toMatchObject({ state: "enabled" });
  });

  it("rejects the explicitly prohibited privileged database usernames, including encoded spellings", () => {
    for (const username of [
      "postgres",
      "stratum_migrator",
      "stratum_bootstrap",
      "service_role",
      "%70ostgres",
      "stratum%5Fmigrator",
      "service%5Frole",
    ]) {
      expectFieldError(
        configured({ STAFF_DATABASE_URL: databaseUrl(username) }),
        "STAFF_DATABASE_URL",
      );
    }
  });

  it("requires a PostgreSQL URL with credentials and a bounded database-name shape, without query options", () => {
    const base = new URL(databaseUrl());
    const mutations: Array<(url: URL) => void> = [
      (url) => {
        url.username = "";
      },
      (url) => {
        url.password = "";
      },
      (url) => {
        url.pathname = "/";
      },
      (url) => {
        url.pathname = "/two/segments";
      },
      (url) => {
        url.pathname = "/database.name";
      },
      (url) => {
        url.pathname = "/encoded%2Fname";
      },
      (url) => {
        url.username = "%not-valid-encoding";
      },
      (url) => {
        url.search = "?sslmode=disable";
      },
      (url) => {
        url.hash = "#synthetic";
      },
    ];
    for (const mutate of mutations) {
      const url = new URL(base);
      mutate(url);
      expectFieldError(configured({ STAFF_DATABASE_URL: url.href }), "STAFF_DATABASE_URL");
    }
    for (const value of [
      undefined,
      "",
      "not-a-url",
      base.href.replace("postgresql:", "postgres:"),
      base.href.replace("postgresql:", "https:"),
    ]) {
      expectFieldError(configured({ STAFF_DATABASE_URL: value }), "STAFF_DATABASE_URL");
    }
    const named = new URL(base);
    named.pathname = "/synthetic_database-16";
    expect(
      readStaffRuntimeConfiguration(configured({ STAFF_DATABASE_URL: named.href })),
    ).toMatchObject({ state: "enabled", databaseHostname: "database.example.invalid" });
  });

  it("keeps deterministic field-only error ordering without exposing later connection inputs", () => {
    const environment = configured({
      STAFF_RATE_LIMIT_REST_URL: "not-a-url",
      STAFF_RATE_LIMIT_REST_TOKEN: "",
      STAFF_CSRF_SECRET: "",
      STAFF_DATABASE_CA_PEM: "",
      STAFF_DATABASE_URL: "not-a-url",
    });
    expectFieldError(environment, "STAFF_RATE_LIMIT_REST_URL");
    environment.STAFF_RATE_LIMIT_REST_URL = "https://synthetic.upstash.io";
    expectFieldError(environment, "STAFF_RATE_LIMIT_REST_TOKEN");
    environment.STAFF_RATE_LIMIT_REST_TOKEN = "t".repeat(20);
    expectFieldError(environment, "STAFF_CSRF_SECRET");
    environment.STAFF_CSRF_SECRET = "s".repeat(43);
    expectFieldError(environment, "STAFF_DATABASE_CA_PEM");
    environment.STAFF_DATABASE_CA_PEM = "-----BEGIN CERTIFICATE-----";
    expectFieldError(environment, "STAFF_DATABASE_URL");
  });
});
