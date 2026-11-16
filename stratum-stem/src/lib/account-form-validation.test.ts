import { describe, expect, it } from "vitest";
import {
  accountPasswordFields,
  accountResendFields,
  accountSignupFields,
} from "./account-form-validation";
import { AccountRequestDenied, boundedAccountForm } from "./account-request-security";

// Authored, NOT RUN: actual schemas and local URL-encoded parser, with synthetic credentials/tokens only.
// No provider password policy, mailbox/delivery, CAPTCHA issuance/consumption, CSRF or browser evidence.
type Operation = "password" | "signup" | "resend";
type Parser = (form: Record<string, string>) => Record<string, string>;
const email = "Synthetic+tag@example.invalid";
const application = "synthetic-application.token_1";
const hosted = "synthetic-hosted.token_2";
const password = "synthetic-password";
const operations: { name: Operation; parse: Parser; keys: readonly string[] }[] = [
  { name: "password", parse: accountPasswordFields, keys: ["email", "password", "auth_captcha"] },
  {
    name: "signup",
    parse: accountSignupFields,
    keys: ["email", "password", "captcha", "auth_captcha"],
  },
  { name: "resend", parse: accountResendFields, keys: ["email", "captcha", "auth_captcha"] },
];
function fields(operation: Operation): Record<string, string> {
  return {
    email,
    ...(operation !== "resend" ? { password } : {}),
    ...(operation !== "password" ? { captcha: application } : {}),
    auth_captcha: hosted,
  };
}
function longEmail(length: number) {
  const suffix = "@example.invalid";
  return "a".repeat(length - suffix.length) + suffix;
}
function denied(parse: Parser, input: Record<string, unknown>) {
  let failure: unknown;
  try {
    parse(input as Record<string, string>);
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
  expect(String(failure)).not.toContain("synthetic-private");
  expect(String(failure)).not.toContain(password);
  expect(String(failure)).not.toContain(application);
  expect(String(failure)).not.toContain(hosted);
}

const invalidEmails: [string, unknown][] = [
  ["missing", undefined],
  ["null", null],
  ["number", 123],
  ["empty", ""],
  ["whitespace", " \t "],
  ["missing-at", "synthetic-private.example.invalid"],
  ["missing-local", "@example.invalid"],
  ["internal-space", "synthetic private@example.invalid"],
  ["double-dot", "synthetic..private@example.invalid"],
  ["missing-domain-dot", "synthetic-private@example"],
  ["query", "synthetic-private@example.invalid?x=1"],
  ["over-limit", longEmail(321)],
];
const invalidCaptchas: [string, unknown][] = [
  ["missing", undefined],
  ["null", null],
  ["number", 123],
  ["empty", ""],
  ["over-limit", "t".repeat(2049)],
  ["leading-space", " token"],
  ["trailing-space", "token "],
  ["plus", "a+b"],
  ["slash", "a/b"],
  ["equals", "a=b"],
  ["internal-space", "a b"],
  ["newline", "a\nb"],
  ["non-ascii", "é"],
];

describe.each(operations)("$name field projection (authored, NOT RUN)", ({ name, parse, keys }) => {
  it("projects only its supported fields without changing frozen input", () => {
    const input = Object.freeze(fields(name));
    const before = { ...input };
    const result = parse(input);
    expect(result).toEqual(before);
    expect(result).not.toBe(input);
    expect(Object.keys(result).sort()).toEqual([...keys].sort());
    expect(input).toEqual(before);
  });
  it.each([
    ["mixed-case", email],
    ["plus-tag", "synthetic+tag@example.invalid"],
    ["surrounding-space", `  ${email}  `],
    ["surrounding-tab-newline", `\t${email}\n`],
  ])("accepts and trims %s email without lowercasing", (_label, value) => {
    const input = { ...fields(name), email: value };
    expect(parse(input)).toEqual({ ...fields(name), email: value.trim() });
    expect(input.email).toBe(value);
  });
  it.each([319, 320])("accepts the schema's %i-character email boundary", (length) => {
    const value = longEmail(length);
    expect(value.length).toBe(length);
    expect(parse({ ...fields(name), email: value }).email).toBe(value);
    // Synthetic long local part exercises the installed schema, not RFC mailbox limits or deliverability.
  });
  it("applies email length after trimming, without changing the supplied form", () => {
    const value = longEmail(320);
    const input = { ...fields(name), email: ` \t${value}\n ` };
    expect(input.email.length).toBeGreaterThan(320);
    expect(parse(input).email).toBe(value);
    expect(input.email).toBe(` \t${value}\n `);
  });
  it.each(invalidEmails)("denies %s email with the fixed public error", (_label, value) => {
    denied(parse, { ...fields(name), email: value });
  });
  it("strips unrelated fields rather than turning them into identity or acceptance", () => {
    const input = Object.freeze({
      ...fields(name),
      csrf: "synthetic-private-csrf",
      role: "service_role",
      user_id: "synthetic-private-user",
      metadata: "synthetic-private-metadata",
      terms_accepted: "true",
      is_test: "false",
      ...(name === "resend" ? { password: "synthetic-private-password" } : {}),
      ...(name === "password" ? { captcha: "synthetic-private-invalid+token" } : {}),
    });
    const before = { ...input };
    expect(parse(input)).toEqual(fields(name));
    expect(input).toEqual(before);
    // Default object projection is not the strict HTTP allowlist; resend rejects extras upstream.
  });
  it("preserves encoded credential/token values through the actual inbound form parser", async () => {
    const input = {
      ...fields(name),
      email: ` \t${email}\n `,
      ...(name !== "resend" ? { password: "  é+synthetic/password=secret\n " } : {}),
    };
    const encoded = new URLSearchParams(input).toString();
    const request = new Request("https://public.example/api/account/synthetic", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
      body: encoded,
    });
    const decoded = await boundedAccountForm(request, keys);
    expect(Object.getPrototypeOf(decoded)).toBeNull();
    expect(decoded).toEqual(input);
    expect(parse(decoded)).toEqual({ ...input, email });
    // Local decode/projection only: not signed-CSRF admission, route dispatch or an Auth operation.
  });
});

describe.each(operations.filter(({ name }) => name !== "resend"))(
  "$name password boundaries (authored, NOT RUN)",
  ({ name, parse }) => {
    it.each([
      ["surrounding-space", "  synthetic-password  "],
      ["tab-newline", "\tsynthetic-password\n"],
      ["all-space", " ".repeat(12)],
      ["non-ascii", "é".repeat(12)],
      ["surrogate-pairs", "🔐".repeat(12)],
      ["embedded-nul", `\u0000${"x".repeat(11)}`],
    ])("preserves %s password exactly without a new composition policy", (_label, value) => {
      expect(parse({ ...fields(name), password: value }).password).toBe(value);
      // Schema acceptance is not a claim that hosted Auth accepts this password.
    });
    it.each(["minimum", "maximum"] as const)(
      "accepts its inclusive %s string-length boundary",
      (boundary) => {
        const length = boundary === "maximum" ? 1024 : name === "signup" ? 12 : 1;
        const value = "p".repeat(length);
        expect(parse({ ...fields(name), password: value }).password).toBe(value);
      },
    );
    it.each<[string, unknown]>([
      ["missing", undefined],
      ["null", null],
      ["number", 123],
      ["array", []],
      ["object", {}],
      ["empty", ""],
      ["over-limit", "p".repeat(1025)],
    ])("denies %s password without reflecting credentials", (_label, value) => {
      denied(parse, { ...fields(name), password: value });
    });
    it.each([
      ["non-ascii", "é".repeat(1024)],
      ["surrogate-pairs", "🔐".repeat(1024)],
      ["combining-sequences", "é".repeat(512)],
    ])("bounds %s by Unicode code points, not UTF-8 bytes or graphemes", (_label, value) => {
      expect([...value]).toHaveLength(1024);
      expect(new TextEncoder().encode(value).byteLength).toBeGreaterThan(1024);
      expect(parse({ ...fields(name), password: value }).password).toBe(value);
      // Installed Zod counts code points; the independent inbound aggregate-byte limit still applies.
    });
    it.each([
      ["surrogate-pairs", "🔐".repeat(1025)],
      ["combining-sequences", "é".repeat(513)],
    ])("denies over-limit %s code points without counting displayed graphemes", (_label, value) => {
      expect([...value].length).toBeGreaterThan(1024);
      denied(parse, { ...fields(name), password: value });
    });
    it("does not normalize canonically equivalent Unicode passwords", () => {
      const composed = "é".repeat(12);
      const decomposed = "é".repeat(12);
      expect(composed.normalize("NFD")).toBe(decomposed);
      expect(composed).not.toBe(decomposed);
      expect(parse({ ...fields(name), password: composed }).password).toBe(composed);
      expect(parse({ ...fields(name), password: decomposed }).password).toBe(decomposed);
    });
  },
);

it.each([1, 11])(
  "does not apply signup's minimum to an existing %i-character password (authored, NOT RUN)",
  (length) => {
    const value = "p".repeat(length);
    expect(accountPasswordFields({ ...fields("password"), password: value }).password).toBe(value);
    denied(accountSignupFields, { ...fields("signup"), password: value });
  },
);

it.each([1, 11, 12])(
  "uses code points for signup's surrogate-pair minimum at %i (authored, NOT RUN)",
  (length) => {
    const value = "🔐".repeat(length);
    expect(value.length).toBe(length * 2);
    expect(accountPasswordFields({ ...fields("password"), password: value }).password).toBe(value);
    if (length < 12) denied(accountSignupFields, { ...fields("signup"), password: value });
    else expect(accountSignupFields({ ...fields("signup"), password: value }).password).toBe(value);
  },
);

const captchaSlots: { name: Operation; parse: Parser; field: "captcha" | "auth_captcha" }[] =
  operations.flatMap(({ name, parse }) =>
    (name === "password"
      ? (["auth_captcha"] as const)
      : (["captcha", "auth_captcha"] as const)
    ).map((field) => ({ name, parse, field })),
  );
describe.each(captchaSlots)(
  "$name $field token shape (authored, NOT RUN)",
  ({ name, parse, field }) => {
    it.each(["a", "abc_DEF-123.xyz", "t".repeat(2048)])(
      "accepts bounded ASCII token %# unchanged",
      (value) => {
        expect(parse({ ...fields(name), [field]: value })[field]).toBe(value);
      },
    );
    it.each(invalidCaptchas)(
      "denies %s token before any consumer verification",
      (_label, value) => {
        denied(parse, { ...fields(name), [field]: value });
      },
    );
  },
);

describe.each(operations.filter(({ name }) => name !== "password"))(
  "$name independent CAPTCHA pair (authored, NOT RUN)",
  ({ name, parse }) => {
    it.each(["a", "abc_DEF-123.xyz", "t".repeat(2048)])(
      "denies equal well-shaped tokens %#",
      (value) => {
        denied(parse, { ...fields(name), captcha: value, auth_captcha: value });
      },
    );
    it("compares tokens case-sensitively without assigning or proving provider provenance", () => {
      const input = { ...fields(name), captcha: "Token_1", auth_captcha: "token_1" };
      expect(parse(input)).toEqual(input);
      const swapped = { ...input, captcha: input.auth_captcha, auth_captcha: input.captcha };
      expect(parse(swapped)).toEqual(swapped);
      // Distinct strings are necessary, not proof of issuance, binding or one-use consumption.
      // Application Siteverify and hosted Auth must independently validate their assigned token.
    });
  },
);
