import { afterEach, describe, expect, it, vi } from "vitest";
import { validateAccountCaptcha } from "./account-captcha-validation";
import { AccountRequestDenied } from "./account-request-security";

// Authored, NOT RUN: pure trusted-response validation, not browser claims or provider verification.
const now = Date.parse("2026-11-07T12:00:00.000Z");
const hostname = "public.example";
const cdata = "a".repeat(64);
const required = ["success", "hostname", "action", "cdata", "challenge_ts"] as const;
function reply(age = 0, action = "account_signup"): Record<string, unknown> {
  return {
    success: true,
    hostname,
    action,
    cdata,
    challenge_ts: new Date(now - age).toISOString(),
  };
}
function rejected(
  result: unknown,
  expectedHostname = hostname,
  action = "account_signup",
  binding = cdata,
) {
  let failure: unknown;
  try {
    validateAccountCaptcha(result, expectedHostname, action, binding, now);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(AccountRequestDenied);
  expect(failure).toMatchObject({
    name: "AccountRequestDenied",
    status: 400,
    message: "This account request could not be accepted.",
  });
  expect(failure).not.toHaveProperty("cause");
}
afterEach(() => {
  vi.restoreAllMocks();
});

describe("application CAPTCHA response validation (authored, NOT RUN)", () => {
  it.each(["account_signup", "account_resend", "account_google"] as const)(
    "accepts exact own fields for %s",
    (action) => {
      expect(() =>
        validateAccountCaptcha(reply(0, action), hostname, action, cdata, now),
      ).not.toThrow();
    },
  );
  it.each([0, 1, 299999])(
    "accepts a challenge aged %i ms within the exclusive five-minute lifetime",
    (age) => {
      expect(() =>
        validateAccountCaptcha(reply(age), hostname, "account_signup", cdata, now),
      ).not.toThrow();
    },
  );
  it.each([-1, 300000, 300001])("rejects future or expired challenge age %i ms", (age) => {
    rejected(reply(age));
  });
  it.each([null, undefined, false, true, 0, 1, "synthetic-private-response", []])(
    "rejects a nonobject response %j",
    (result) => {
      rejected(result);
    },
  );
  it.each(required)("requires an own %s field rather than a missing field", (field) => {
    const result = reply();
    delete result[field];
    rejected(result);
  });
  it.each(required)("does not accept inherited %s authority", (field) => {
    const complete = reply();
    const result: Record<string, unknown> = Object.create({ [field]: complete[field] });
    for (const key of required) if (key !== field) result[key] = complete[key];
    rejected(result);
  });
  it.each([
    ["success", false],
    ["success", "true"],
    ["success", 1],
    ["hostname", null],
    ["hostname", 1],
    ["action", null],
    ["action", 1],
    ["cdata", null],
    ["cdata", 1],
    ["challenge_ts", null],
    ["challenge_ts", 0],
    ["challenge_ts", new Date(now)],
  ] as const)("rejects wrong-type or false %s value %j", (field, value) => {
    rejected({ ...reply(), [field]: value });
  });
  it.each([
    "PUBLIC.example",
    "public.example.",
    "public.example:443",
    "https://public.example",
    "public.example.attacker.invalid",
  ])("does not normalize or suffix-match hostname %s", (value) => {
    rejected({ ...reply(), hostname: value });
  });
  it.each(["account_signup ", "ACCOUNT_SIGNUP", "account_google"])(
    "does not accept a different action %s",
    (action) => {
      rejected({ ...reply(), action });
    },
  );
  it.each([cdata.toUpperCase(), "b".repeat(64), "", `${cdata} `])(
    "requires the exact opaque binding %j",
    (binding) => {
      rejected({ ...reply(), cdata: binding });
    },
  );
  it.each(["", "not-a-timestamp", "2026-99-99T12:00:00.000Z"])(
    "rejects an unparseable timestamp %j",
    (challenge_ts) => {
      rejected({ ...reply(), challenge_ts });
    },
  );
  it("allows provider metadata only alongside the required matching own fields", () => {
    expect(() =>
      validateAccountCaptcha(
        { ...reply(), "error-codes": [], metadata: { ephemeral_id: "synthetic-id" } },
        hostname,
        "account_signup",
        cdata,
        now,
      ),
    ).not.toThrow();
    // This validator deliberately does not enforce a result-only envelope like the Redis helpers.
  });
  it("accepts an ordinary null-prototype object with all required own fields", () => {
    const result = Object.assign(Object.create(null) as Record<string, unknown>, reply());
    expect(() =>
      validateAccountCaptcha(result, hostname, "account_signup", cdata, now),
    ).not.toThrow();
  });
  it("uses the current validation time when no explicit clock is supplied", () => {
    vi.spyOn(Date, "now").mockReturnValue(now);
    expect(() =>
      validateAccountCaptcha(reply(299999), hostname, "account_signup", cdata),
    ).not.toThrow();
    expect(() => validateAccountCaptcha(reply(300000), hostname, "account_signup", cdata)).toThrow(
      AccountRequestDenied,
    );
    expect(Date.now).toHaveBeenCalledTimes(2);
  });
});
