import { describe, expect, it } from "vitest";
import type { JwtPayload, User } from "@supabase/supabase-js";
import { RequestDenied } from "./request-security";
import { validateVerifiedIdentity } from "./staff-identity-validation";

// Synthetic inputs only. This parser does not verify a signature or contact Auth.
const now = 1_900_000_000_000;
const seconds = now / 1000;
const userId = "10000000-0000-4000-8000-000000000001";
const sessionId = "20000000-0000-4000-8000-000000000002";
const supabaseUrl = "https://project.supabase.co";

function fixture(
  claimOverrides: Record<string, unknown> = {},
  userOverrides: Record<string, unknown> = {},
) {
  const claims = {
    iss: `${supabaseUrl}/auth/v1`,
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    aal: "aal1",
    session_id: sessionId,
    iat: seconds - 60,
    exp: seconds + 300,
    ...claimOverrides,
  } as unknown as JwtPayload;
  const user = {
    id: userId,
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date(now - 120_000).toISOString(),
    email: "synthetic@example.invalid",
    email_confirmed_at: new Date(now - 60_000).toISOString(),
    is_anonymous: false,
    ...userOverrides,
  } as unknown as User;
  return { claims, user };
}

function expectDenied(
  claimOverrides: Record<string, unknown> = {},
  userOverrides: Record<string, unknown> = {},
) {
  const f = fixture(claimOverrides, userOverrides);
  let caught: unknown;
  try {
    validateVerifiedIdentity(f.claims, f.user, supabaseUrl, now);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(RequestDenied);
  expect(caught).toMatchObject({
    name: "RequestDenied",
    status: 401,
    message: "This request could not be accepted.",
  });
}

describe("private identity validation (synthetic parser source; execution deferred)", () => {
  it("projects only identity/session/assurance/expiry, never metadata authority or legal acceptance", () => {
    const f = fixture(
      {
        aud: ["authenticated"],
        aal: "aal2",
        nbf: seconds,
        staff_role: "owner",
        is_test: true,
      },
      {
        user_metadata: { role: "owner", grants: ["all"], terms_accepted: true },
        app_metadata: { provider: "google" },
        phone: "synthetic-not-a-phone",
      },
    );
    expect(validateVerifiedIdentity(f.claims, f.user, supabaseUrl, now)).toEqual({
      userId,
      authSessionId: sessionId,
      assurance: "aal2",
      expiresAt: now + 300_000,
    });
    // This projection is not membership, original issuance, onboarding or private admission.
  });

  it("accepts aal1 identity without implying aal2 admission", () => {
    const f = fixture();
    expect(validateVerifiedIdentity(f.claims, f.user, supabaseUrl, now)).toEqual({
      userId,
      authSessionId: sessionId,
      assurance: "aal1",
      expiresAt: now + 300_000,
    });
  });

  it("requires the exact configured issuer, authenticated audience and signed role", () => {
    for (const iss of [
      undefined,
      "",
      `${supabaseUrl}/auth/v1/`,
      "https://other.supabase.co/auth/v1",
    ])
      expectDenied({ iss });
    for (const aud of [
      undefined,
      "anon",
      [],
      ["anon"],
      ["authenticated", "anon"],
      ["authenticated", "authenticated"],
      1,
    ])
      expectDenied({ aud });
    for (const role of [undefined, "anon", "service_role", "owner", "Authenticated"])
      expectDenied({ role });
  });

  it("requires canonical lowercase identifiers and a matching live user", () => {
    for (const id of [
      undefined,
      null,
      1,
      "",
      "not-a-uuid",
      `${userId}\n`,
      "abcdefAB-0000-4000-8000-000000000001",
      { toString: () => userId },
    ])
      expectDenied({ sub: id }, { id });
    expectDenied({}, { id: "10000000-0000-4000-8000-000000000003" });
    for (const session_id of [
      undefined,
      null,
      1,
      "",
      "not-a-uuid",
      `${sessionId}\n`,
      "abcdefAB-0000-4000-8000-000000000002",
      { toString: () => sessionId },
    ])
      expectDenied({ session_id });
    // Private UUID syntax does not currently enforce public version/variant constraints.
  });

  it("rejects expired, nonfinite, mistyped or future signed time fields", () => {
    for (const exp of [
      undefined,
      null,
      "1900000300",
      NaN,
      Infinity,
      -Infinity,
      seconds,
      seconds - 1,
    ])
      expectDenied({ exp });
    for (const iat of [undefined, null, "1899999940", NaN, Infinity, -Infinity, seconds + 1])
      expectDenied({ iat });
    expectDenied({ iat: seconds + 300, exp: seconds + 300 });
    for (const nbf of [null, "1900000000", NaN, Infinity, -Infinity, seconds + 1])
      expectDenied({ nbf });
    const f = fixture({ iat: seconds, nbf: seconds, exp: seconds + 1 });
    expect(validateVerifiedIdentity(f.claims, f.user, supabaseUrl, now)).toMatchObject({
      expiresAt: now + 1000,
    });
  });

  it("requires a nonanonymous live user and live email confirmation, not metadata", () => {
    expectDenied({}, { is_anonymous: true });
    for (const email_confirmed_at of [
      undefined,
      null,
      "",
      "not-a-date",
      new Date(now + 1000).toISOString(),
    ])
      expectDenied({}, { email_confirmed_at, user_metadata: { email_verified: true } });
    for (const email of [
      undefined,
      null,
      "",
      123,
      {},
      ["synthetic@example.invalid"],
      { length: 20 },
      "e".repeat(321),
    ])
      expectDenied({}, { email });
    const f = fixture(
      {},
      { email: "e".repeat(320), email_confirmed_at: new Date(now).toISOString() },
    );
    expect(validateVerifiedIdentity(f.claims, f.user, supabaseUrl, now)).toMatchObject({ userId });
  });

  it("requires a signed aal1/aal2 value independent of browser-editable claims", () => {
    for (const aal of [undefined, null, "", "AAL2", "aal3", 2])
      expectDenied({ aal }, { user_metadata: { aal: "aal2", mfa_verified: true } });
  });
});
