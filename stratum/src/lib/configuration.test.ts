import { describe, expect, it } from "vitest";
import {
  CONFIGURATION_FIELDS,
  ConfigurationError,
  readFoundationConfiguration,
} from "./configuration";

const configured = (origin = "http://127.0.0.1:3000", key = "sb_publishable_" + "a".repeat(24)) =>
  Object.fromEntries(
    CONFIGURATION_FIELDS.map((field, index) => [
      field,
      [origin, "https://project.supabase.co", key][index],
    ]),
  );

function legacyKey(role: string) {
  return [
    Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
    Buffer.from(JSON.stringify({ role })).toString("base64url"),
    "signature",
  ].join(".");
}

describe("foundation configuration", () => {
  it("runs with blank environment values and no account", () => {
    expect(readFoundationConfiguration({})).toEqual({
      state: "unconfigured",
      authenticationEnabled: false,
    });
    expect(
      readFoundationConfiguration(
        Object.fromEntries(CONFIGURATION_FIELDS.map((field) => [field, " "])),
      ),
    ).toEqual({ state: "unconfigured", authenticationEnabled: false });
  });
  it("does not activate authentication when complete values are supplied", () => {
    const result = readFoundationConfiguration(configured());
    expect(result.state).toBe("configured");
    expect(result.authenticationEnabled).toBe(false);
  });
  it("rejects partial configuration with field-only errors", () => {
    expect(() =>
      readFoundationConfiguration({ [CONFIGURATION_FIELDS[0]]: "https://example.invalid" }),
    ).toThrow(ConfigurationError);
  });
  it("rejects insecure remote origins, credentials and callback paths", () => {
    for (const value of [
      "http://example.invalid",
      "https://user:private@example.invalid",
      "https://example.invalid/auth/callback",
      "https://example.invalid?token=private",
      "https://example.invalid#private",
      "not-a-url",
    ])
      expect(() => readFoundationConfiguration(configured(value))).toThrow(ConfigurationError);
    expect(readFoundationConfiguration(configured("https://example.invalid/"))).toMatchObject({
      appOrigin: "https://example.invalid",
    });
  });
  it("rejects privileged keys without including the value in its error", () => {
    const secret = "sb_" + "secret_" + "b".repeat(24);
    try {
      readFoundationConfiguration(configured(undefined, secret));
      expect.fail("Privileged key was accepted");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as Error).message).not.toContain(secret);
      expect((error as Error).message).toContain(CONFIGURATION_FIELDS[2]);
    }
    expect(() =>
      readFoundationConfiguration(configured(undefined, legacyKey("service_role"))),
    ).toThrow(ConfigurationError);
  });
  it("accepts only the legacy anon role and still leaves authentication disabled", () => {
    expect(
      readFoundationConfiguration(configured(undefined, legacyKey("anon"))).authenticationEnabled,
    ).toBe(false);
    expect(() => readFoundationConfiguration(configured(undefined, "malformed"))).toThrow(
      ConfigurationError,
    );
  });
});
