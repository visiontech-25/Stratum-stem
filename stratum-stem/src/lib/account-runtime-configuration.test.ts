import { describe, expect, it } from "vitest";
import { ConfigurationError, readFoundationConfiguration } from "./configuration";
import {
  ACCOUNT_REVIEW_GATES,
  readAccountRuntimeConfiguration,
} from "./account-runtime-configuration";

type Environment = Record<string, string | undefined>;

// Synthetic parser inputs only. Never read, write or activate the real environment.
function reviewed(overrides: Environment = {}): Environment {
  return {
    NEXT_PUBLIC_APP_ORIGIN: "https://public.example",
    NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: `sb_publishable_${"p".repeat(24)}`,
    ...Object.fromEntries(ACCOUNT_REVIEW_GATES.map((field) => [field, "true"])),
    ACCOUNT_CSRF_SECRET: "c".repeat(43),
    ACCOUNT_RATE_LIMIT_REST_URL: "https://synthetic.upstash.io/",
    ACCOUNT_RATE_LIMIT_REST_TOKEN: "r".repeat(24),
    ACCOUNT_ABUSE_NAMESPACE: "synthetic-account",
    ACCOUNT_TRUSTED_NETWORK_HEADER: "cf-connecting-ip",
    ACCOUNT_TURNSTILE_SECRET: "t".repeat(24),
    NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY: "s".repeat(24),
    ...overrides,
  };
}

function expectFieldFailure(field: string, value: string | undefined) {
  let failure: unknown;
  try {
    readAccountRuntimeConfiguration(reviewed({ [field]: value }));
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(ConfigurationError);
  expect((failure as Error).message).toBe(new ConfigurationError([field]).message);
}

describe("account runtime configuration (pure synthetic parser; execution deferred)", () => {
  it("stays disabled with no foundation even when all review acknowledgements are supplied", () => {
    expect(readAccountRuntimeConfiguration({})).toEqual({ state: "disabled" });
    expect(
      readAccountRuntimeConfiguration(
        Object.fromEntries(ACCOUNT_REVIEW_GATES.map((field) => [field, "true"])),
      ),
    ).toEqual({ state: "disabled" });
  });

  it("requires the exact independent set of eight review acknowledgements", () => {
    expect(ACCOUNT_REVIEW_GATES).toEqual([
      "ACCOUNT_AUTH_CONFIGURATION_REVIEWED",
      "ACCOUNT_SIGNED_IDENTITY_REVIEWED",
      "ACCOUNT_PKCE_REDIRECTS_REVIEWED",
      "ACCOUNT_TURNSTILE_REVIEWED",
      "ACCOUNT_ABUSE_CONTROLS_REVIEWED",
      "ACCOUNT_NETWORK_INGRESS_REVIEWED",
      "ACCOUNT_AUTH_REVOCATION_REVIEWED",
      "ACCOUNT_SESSION_FENCES_REVIEWED",
    ]);
    expect(new Set(ACCOUNT_REVIEW_GATES).size).toBe(8);
  });

  it.each(ACCOUNT_REVIEW_GATES)("fails closed unless %s is exactly true", (field) => {
    for (const value of [undefined, "", "false", "TRUE", "1", " true", "true "]) {
      // Invalid dormant runtime fields must neither be retained nor turn the disabled result into activation.
      expect(
        readAccountRuntimeConfiguration(
          reviewed({
            [field]: value,
            ACCOUNT_CSRF_SECRET: "invalid-dormant-secret",
          }),
        ),
      ).toEqual({ state: "disabled" });
    }
  });

  it("does not bypass foundation validation when account gates are disabled", () => {
    expectFieldFailure("NEXT_PUBLIC_SUPABASE_URL", undefined);
    expect(() =>
      readAccountRuntimeConfiguration({
        NEXT_PUBLIC_APP_ORIGIN: "https://public.example",
      }),
    ).toThrow(ConfigurationError);
    expect(() =>
      readAccountRuntimeConfiguration(
        reviewed({
          ACCOUNT_AUTH_CONFIGURATION_REVIEWED: "false",
          NEXT_PUBLIC_APP_ORIGIN: "http://remote.example",
        }),
      ),
    ).toThrow(ConfigurationError);
  });

  it("returns only named server runtime values without promoting foundation availability", () => {
    const environment = reviewed({ UNRELATED_PRIVATE_VALUE: "never-retained" });
    const before = { ...environment };
    const result = readAccountRuntimeConfiguration(Object.freeze(environment));
    expect(result).toEqual({
      state: "enabled",
      appOrigin: "https://public.example",
      supabaseUrl: "https://project.supabase.co",
      publishableKey: environment.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      csrfSecret: environment.ACCOUNT_CSRF_SECRET,
      rateLimitUrl: environment.ACCOUNT_RATE_LIMIT_REST_URL,
      rateLimitToken: environment.ACCOUNT_RATE_LIMIT_REST_TOKEN,
      abuseNamespace: environment.ACCOUNT_ABUSE_NAMESPACE,
      networkHeader: "cf-connecting-ip",
      turnstileSecret: environment.ACCOUNT_TURNSTILE_SECRET,
      turnstileSiteKey: environment.NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY,
      secureCookies: true,
    });
    expect(environment).toEqual(before);
    expect(readFoundationConfiguration(environment).authenticationEnabled).toBe(false);
    // An enabled parser result is not reviewed-provider, issued-session or authorization evidence.
  });

  it("derives cookie security from the normalized application origin only", () => {
    for (const origin of ["http://127.0.0.1:3000", "http://localhost:3000", "http://[::1]:3000"]) {
      expect(
        readAccountRuntimeConfiguration(reviewed({ NEXT_PUBLIC_APP_ORIGIN: `${origin}/` })),
      ).toMatchObject({ state: "enabled", appOrigin: origin, secureCookies: false });
    }
    expect(
      readAccountRuntimeConfiguration(
        reviewed({ NEXT_PUBLIC_APP_ORIGIN: " https://public.example/ " }),
      ),
    ).toMatchObject({ state: "enabled", appOrigin: "https://public.example", secureCookies: true });
  });

  it("accepts only the two named reviewed ingress headers without a forwarded-header fallback", () => {
    for (const header of ["cf-connecting-ip", "x-real-ip"]) {
      expect(
        readAccountRuntimeConfiguration(reviewed({ ACCOUNT_TRUSTED_NETWORK_HEADER: header })),
      ).toMatchObject({ state: "enabled", networkHeader: header });
    }
    for (const header of [
      undefined,
      "",
      "x-forwarded-for",
      "forwarded",
      "CF-Connecting-IP",
      "x-real-ip ",
    ]) {
      expectFieldFailure("ACCOUNT_TRUSTED_NETWORK_HEADER", header);
    }
  });

  it("rejects rate-limit endpoint trust confusion and non-root URL components with field-only errors", () => {
    for (const value of [
      undefined,
      "",
      "not-a-url",
      "http://synthetic.upstash.io/",
      "https://upstash.io/",
      "https://synthetic.upstash.io.attacker.example/",
      "https://other.example/",
      "https://synthetic.upstash.io:8443/",
      "https://user:synthetic-private@synthetic.upstash.io/",
      "https://synthetic.upstash.io/commands",
      "https://synthetic.upstash.io/?token=synthetic-private",
      "https://synthetic.upstash.io/#synthetic-private",
    ])
      expectFieldFailure("ACCOUNT_RATE_LIMIT_REST_URL", value);
  });

  it.each([
    ["ACCOUNT_CSRF_SECRET", 43, 128, "c"],
    ["ACCOUNT_RATE_LIMIT_REST_TOKEN", 20, 4096, "r"],
    ["ACCOUNT_ABUSE_NAMESPACE", 8, 40, "a"],
    ["ACCOUNT_TURNSTILE_SECRET", 20, 2048, "t"],
    ["NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY", 20, 128, "s"],
  ] as const)(
    "enforces %s bounds and rejects whitespace rather than rewriting credentials",
    (field, min, max, character) => {
      for (const size of [min, max]) {
        expect(
          readAccountRuntimeConfiguration(reviewed({ [field]: character.repeat(size) })).state,
        ).toBe("enabled");
      }
      for (const value of [
        undefined,
        "",
        character.repeat(min - 1),
        character.repeat(max + 1),
        ` ${character.repeat(min)}`,
        `${character.repeat(min)} `,
        `${character.repeat(min)}\n`,
        `${character.repeat(min)}.`,
        `${character.repeat(min)}é`,
      ]) {
        expectFieldFailure(field, value);
      }
    },
  );

  it("preserves the allowed token alphabets and rejects wider token/namespace alphabets", () => {
    expect(
      readAccountRuntimeConfiguration(
        reviewed({
          ACCOUNT_CSRF_SECRET: `A_-${"c".repeat(40)}`,
          ACCOUNT_RATE_LIMIT_REST_TOKEN: `A_=-${"r".repeat(20)}`,
          ACCOUNT_ABUSE_NAMESPACE: "account-123",
          ACCOUNT_TURNSTILE_SECRET: `A_-${"t".repeat(20)}`,
          NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY: `A_-${"s".repeat(20)}`,
        }),
      ).state,
    ).toBe("enabled");
    expectFieldFailure("ACCOUNT_CSRF_SECRET", `${"c".repeat(43)}=`);
    expectFieldFailure("ACCOUNT_RATE_LIMIT_REST_TOKEN", `${"r".repeat(24)}+`);
    expectFieldFailure("ACCOUNT_ABUSE_NAMESPACE", "Account_123");
    expectFieldFailure("ACCOUNT_TURNSTILE_SECRET", `${"t".repeat(24)}=`);
    expectFieldFailure("NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY", `${"s".repeat(24)}=`);
  });

  it("rejects privileged foundation keys without exposing supplied values in diagnostics", () => {
    const secret = `sb_secret_${"synthetic-private".repeat(3)}`;
    expectFieldFailure("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", secret);
    const serviceRole = [
      Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
      Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url"),
      "synthetic-signature",
    ].join(".");
    expectFieldFailure("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", serviceRole);
  });
});
