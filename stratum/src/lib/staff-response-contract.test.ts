import { describe, expect, it } from "vitest";
import {
  parseStaffSuccess,
  staffEndpoints,
  staffSuccessMessage,
  type StaffClientCommand,
} from "./staff-response-contract";

const id = "00000000-0000-0000-0000-000000000001";
const projection = { current_session_id: id, sessions: [], more_available: false };
const acknowledged = {
  ok: true,
  privateRevoked: true,
  providerAcknowledged: true,
  next: "/login",
  message: "Private revocation committed and Auth acknowledged revocation.",
};
const partial = {
  ok: true,
  privateRevoked: true,
  providerAcknowledged: false,
  next: "/mfa",
  message:
    "Private revocation committed. Auth revocation was not acknowledged; retry Auth sign-out on the MFA screen.",
};
const noncurrent = {
  ok: true,
  privateRevoked: true,
  providerAcknowledged: null,
  message: "The selected private session is revoked. No provider-session revocation is claimed.",
};

describe("command-bound staff success responses", () => {
  it("maps every command to a fixed endpoint and accepts only its own success shape", () => {
    expect(staffEndpoints).toEqual({
      password: "/auth/password",
      google: "/auth/google",
      admit: "/auth/admit",
      cancel: "/auth/cancel",
      complete: "/auth/complete",
      factors: "/auth/factors",
      list: "/api/staff/sessions",
      logout: "/api/staff/sessions",
      revoke: "/api/staff/sessions",
      revoke_all: "/api/staff/sessions",
    });
    expect(parseStaffSuccess("password", { ok: true, next: "/mfa" })).toEqual({
      ok: true,
      next: "/mfa",
    });
    expect(parseStaffSuccess("admit", { ok: true, next: "/" })).toEqual({ ok: true, next: "/" });
    expect(
      parseStaffSuccess("cancel", { ok: true, next: "/login", providerAcknowledged: true }),
    ).toEqual({ ok: true, next: "/login", providerAcknowledged: true });
    expect(parseStaffSuccess("list", { ok: true, projection })).toEqual({ ok: true, projection });
    expect(() => parseStaffSuccess("password", { ok: true, next: "/sessions" })).toThrow();
    expect(() => parseStaffSuccess("admit", { ok: true, next: "/mfa" })).toThrow();
    expect(() =>
      parseStaffSuccess("cancel", { ok: true, next: "/login", providerAcknowledged: false }),
    ).toThrow();
    expect(() =>
      parseStaffSuccess("list", {
        ok: true,
        projection: { ...projection, access_token: "synthetic-only" },
      }),
    ).toThrow();
  });

  it("accepts only a bounded unique own-factor projection without provider metadata", () => {
    expect(parseStaffSuccess("factors", { ok: true, factors: [{ id }] })).toEqual({
      ok: true,
      factors: [{ id }],
    });
    expect(parseStaffSuccess("factors", { ok: true, factors: [] })).toEqual({
      ok: true,
      factors: [],
    });
    for (const value of [
      { ok: true, factors: [{ id }, { id }] },
      { ok: true, factors: [{ id, secret: "synthetic-secret" }] },
      { ok: true, factors: [{ id: "invalid" }] },
      { ok: true, factors: [], userId: id },
      { ok: true, factors: Array.from({ length: 11 }, () => ({ id })) },
    ])
      expect(() => parseStaffSuccess("factors", value)).toThrow();
  });

  it("does not equate an ok flag, extra sensitive fields or arbitrary messages with success", () => {
    const commands: StaffClientCommand[] = [
      "password",
      "google",
      "admit",
      "cancel",
      "factors",
      "list",
      "logout",
      "revoke",
      "revoke_all",
    ];
    for (const command of commands) {
      for (const body of [null, [], { ok: true }, { ok: false }, { ok: "true" }]) {
        expect(() => parseStaffSuccess(command, body)).toThrow();
      }
    }
    expect(() =>
      parseStaffSuccess("password", { ok: true, next: "/mfa", access_token: "synthetic-only" }),
    ).toThrow();
    expect(() =>
      parseStaffSuccess("logout", { ...acknowledged, message: "Everything is operational." }),
    ).toThrow();
    for (const command of ["toString", "__proto__", "arbitrary.sql"]) {
      expect(() => parseStaffSuccess(command as StaffClientCommand, { ok: true })).toThrow();
    }
  });

  it("preserves private/provider distinctions and binds acknowledgement to navigation", () => {
    const commands: StaffClientCommand[] = ["logout", "revoke", "revoke_all"];
    for (const command of commands) {
      expect(parseStaffSuccess(command, acknowledged)).toEqual(acknowledged);
      expect(parseStaffSuccess(command, partial)).toEqual(partial);
      expect(() => parseStaffSuccess(command, { ...partial, next: "/login" })).toThrow();
      expect(() => parseStaffSuccess(command, { ...acknowledged, next: "/mfa" })).toThrow();
      expect(() =>
        parseStaffSuccess(command, { ...acknowledged, privateRevoked: false }),
      ).toThrow();
      expect(() =>
        parseStaffSuccess(command, { ...acknowledged, next: "https://other.example.invalid" }),
      ).toThrow();
      expect(() =>
        parseStaffSuccess(command, { ...acknowledged, providerAcknowledged: "true" }),
      ).toThrow();
    }
    expect(parseStaffSuccess("revoke", noncurrent)).toEqual(noncurrent);
    expect(() => parseStaffSuccess("logout", noncurrent)).toThrow();
    expect(() => parseStaffSuccess("revoke_all", noncurrent)).toThrow();
    expect(() => parseStaffSuccess("revoke", { ...noncurrent, next: "/login" })).toThrow();
    expect(() =>
      parseStaffSuccess("revoke", { ...noncurrent, providerAcknowledged: true }),
    ).toThrow();
  });

  it("bounds provider navigation without inventing the server's exact Auth origin", () => {
    for (const providerUrl of [
      "https://auth.example.invalid/auth/v1/authorize?provider=google&synthetic_flow=source",
      "http://127.0.0.1:54321/auth/v1/authorize?provider=google",
      "http://localhost:54321/auth/v1/authorize?provider=google",
      "http://[::1]:54321/auth/v1/authorize?provider=google",
    ]) {
      expect(parseStaffSuccess("google", { ok: true, providerUrl })).toEqual({
        ok: true,
        providerUrl,
      });
    }
    for (const providerUrl of [
      "http://auth.example.invalid/auth/v1/authorize?provider=google",
      "https://user:password@auth.example.invalid/auth/v1/authorize?provider=google",
      "https://auth.example.invalid/auth/v1/authorize?provider=google#fragment",
      "https://auth.example.invalid/other?provider=google",
      "https://auth.example.invalid/auth/v1/authorize?provider=email",
      "https://auth.example.invalid/auth/v1/authorize?provider=google&provider=google",
      "//auth.example.invalid/auth/v1/authorize?provider=google",
      "javascript:alert(1)",
      "https://auth.example.invalid/auth/v1/authorize?provider=google&x=" + "a".repeat(4096),
    ]) {
      expect(() => parseStaffSuccess("google", { ok: true, providerUrl })).toThrow();
    }
  });

  it("uses fixed pre-admission copy and retains partial or private-only revocation copy", () => {
    const password = parseStaffSuccess("password", { ok: true, next: "/mfa" });
    expect(staffSuccessMessage("password", password)).toContain("staff access is not yet admitted");
    expect(staffSuccessMessage("revoke_all", parseStaffSuccess("revoke_all", partial))).toBe(
      partial.message,
    );
    expect(staffSuccessMessage("revoke", parseStaffSuccess("revoke", noncurrent))).toBe(
      noncurrent.message,
    );
  });
});
