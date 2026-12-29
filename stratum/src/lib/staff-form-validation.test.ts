import { describe, expect, it } from "vitest";
import { staffPasswordFields, staffSessionFields, staffTotpFields } from "./staff-form-validation";

const id = "00000000-0000-0000-0000-000000000001";
describe("fixed staff form contracts", () => {
  it("trims only email and preserves sign-in passwords without signup rules", () => {
    expect(
      staffPasswordFields({
        csrf: "nonce",
        email: "  member@example.invalid  ",
        password: " x ",
        captcha_token: "synthetic-token",
      }),
    ).toEqual({
      email: "member@example.invalid",
      password: " x ",
      options: { captchaToken: "synthetic-token" },
    });
    for (const password of ["", "a".repeat(1025), "hidden\0value"]) {
      expect(() =>
        staffPasswordFields({
          csrf: "nonce",
          email: "member@example.invalid",
          password,
          captcha_token: "synthetic-token",
        }),
      ).toThrow();
    }
    expect(() => staffPasswordFields({ csrf: "nonce", email: "invalid", password: "x" })).toThrow();
    expect(() =>
      staffPasswordFields({
        csrf: "nonce",
        email: "member@example.invalid",
        password: "x",
        role: "owner",
      }),
    ).toThrow();
    expect(() => staffPasswordFields({ email: "member@example.invalid", password: "x" })).toThrow();
  });
  it("requires a bounded CAPTCHA token without trimming or accepting extra authority", () => {
    const fields = { csrf: "nonce", email: "member@example.invalid", password: "x" };
    expect(() => staffPasswordFields(fields)).toThrow();
    for (const captcha_token of ["", " ", " token", "token\n", "a".repeat(2049), "<script>"]) {
      expect(() => staffPasswordFields({ ...fields, captcha_token })).toThrow();
    }
    expect(() =>
      staffPasswordFields({ ...fields, captcha_token: "synthetic-token", role: "owner" }),
    ).toThrow();
  });
  it("accepts six digits only with the exact fields", () => {
    expect(staffTotpFields({ csrf: "nonce", code: "012345", factor_id: id })).toEqual({
      code: "012345",
      factorId: id,
    });
    for (const code of ["12345", "1234567", " 123456", "abcdef", "１２３４５６"]) {
      expect(() => staffTotpFields({ csrf: "nonce", code, factor_id: id })).toThrow();
    }
    expect(() => staffTotpFields({ csrf: "nonce", code: "123456" })).toThrow();
    for (const factor_id of ["", "not-a-uuid", ` ${id}`, `${id}\n`])
      expect(() => staffTotpFields({ csrf: "nonce", code: "123456", factor_id })).toThrow();
    expect(() =>
      staffTotpFields({ csrf: "nonce", code: "123456", factor_id: id, challenge_id: id }),
    ).toThrow();
  });
  it("binds fixed session commands and rejects arbitrary operations or unnecessary codes", () => {
    for (const kind of ["list", "logout"]) {
      expect(staffSessionFields({ csrf: "nonce", kind })).toEqual({ command: { kind } });
      expect(() => staffSessionFields({ csrf: "nonce", kind, code: "123456" })).toThrow();
    }
    expect(
      staffSessionFields({
        csrf: "nonce",
        kind: "revoke",
        session_id: id,
        code: "123456",
        factor_id: id,
      }),
    ).toEqual({ command: { kind: "revoke", sessionId: id }, code: "123456", factorId: id });
    expect(
      staffSessionFields({ csrf: "nonce", kind: "revoke_all", code: "123456", factor_id: id }),
    ).toEqual({ command: { kind: "revoke_all" }, code: "123456", factorId: id });
    const invalidFields: Record<string, string>[] = [
      { kind: "arbitrary.sql" },
      { kind: "revoke", code: "123456", session_id: "invalid" },
      { kind: "revoke", session_id: id },
      { kind: "revoke_all", code: "123456", session_id: id },
      { kind: "list", target: id },
    ];
    for (const fields of invalidFields)
      expect(() => staffSessionFields({ csrf: "nonce", ...fields })).toThrow();
  });
});
