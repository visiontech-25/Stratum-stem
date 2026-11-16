import { describe, expect, it } from "vitest";
import type { JwtPayload, User } from "@supabase/supabase-js";
import { AccountRequestDenied } from "./account-request-security";
import { validateAccountIdentity } from "./account-identity-validation";

// Synthetic SDK-shaped inputs only: these fixtures are not signed/live identity evidence.
const now = 1_900_000_000_000;
const seconds = now / 1000;
const supabaseUrl = "https://project.supabase.co";
const userId = "10000000-0000-4000-8000-000000000001";
const sessionId = "20000000-0000-4000-8000-000000000002";
const otherId = "30000000-0000-4000-8000-000000000003";

function claims(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    iss: `${supabaseUrl}/auth/v1`,
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    session_id: sessionId,
    aal: "aal1",
    iat: seconds - 60,
    exp: seconds + 300,
    ...overrides,
  };
}

function user(overrides: Partial<User> = {}): User {
  return {
    id: userId,
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date(now - 120_000).toISOString(),
    email: "synthetic@example.invalid",
    email_confirmed_at: new Date(now - 60_000).toISOString(),
    is_anonymous: false,
    ...overrides,
  };
}

function expectDenied(signed: JwtPayload, live: User, origin = supabaseUrl) {
  let failure: unknown;
  try {
    validateAccountIdentity(signed, live, origin, now);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(AccountRequestDenied);
  expect(failure).toMatchObject({ status: 401, name: "AccountRequestDenied" });
  expect((failure as Error).message).toBe("This account request could not be accepted.");
}

// Deliberately malformed runtime values cross the typed SDK boundary only in negative cases.
function malformedClaims(field: keyof JwtPayload, value: unknown): JwtPayload {
  return { ...claims(), [field]: value } as JwtPayload;
}
function malformedUser(field: keyof User, value: unknown): User {
  return { ...user(), [field]: value } as User;
}

describe("account identity validation (synthetic fixtures; execution deferred)", () => {
  it("projects only the matching user/session identity, assurance and millisecond expiry", () => {
    const signed = claims();
    const live = user();
    const beforeClaims = structuredClone(signed);
    const beforeUser = structuredClone(live);
    expect(
      validateAccountIdentity(Object.freeze(signed), Object.freeze(live), supabaseUrl, now),
    ).toEqual({
      userId,
      authSessionId: sessionId,
      assurance: "aal1",
      expiresAt: now + 300_000,
    });
    expect(signed).toEqual(beforeClaims);
    expect(live).toEqual(beforeUser);
  });

  it("accepts only aal1/aal2 and the exact single authenticated audience", () => {
    for (const aal of ["aal1", "aal2"] as const) {
      for (const aud of ["authenticated", ["authenticated"]]) {
        expect(
          validateAccountIdentity(claims({ aal, aud }), user(), supabaseUrl, now),
        ).toMatchObject({ assurance: aal });
      }
    }
    for (const aud of [
      undefined,
      null,
      "anon",
      "authenticated ",
      [],
      ["anon"],
      ["authenticated", "anon"],
      ["authenticated", "authenticated"],
      123,
    ]) {
      expectDenied(malformedClaims("aud", aud), user());
    }
    for (const aal of [undefined, null, "aal3", "AAL2", "aal2 ", 2]) {
      expectDenied(malformedClaims("aal", aal), user());
    }
  });

  it("requires the exact configured issuer and authenticated role", () => {
    for (const iss of [
      undefined,
      "",
      `${supabaseUrl}/auth/v1/`,
      "https://other.example/auth/v1",
      "http://project.supabase.co/auth/v1",
      `${supabaseUrl}/auth/v1?token=synthetic-private`,
    ]) {
      expectDenied(malformedClaims("iss", iss), user());
    }
    for (const role of [undefined, "", "anon", "service_role", "superuser", "authenticated "]) {
      expectDenied(malformedClaims("role", role), user());
    }
    expectDenied(claims(), user(), "https://different-project.supabase.co");
  });

  it("requires matching live identity and syntactically valid user/session UUIDs", () => {
    expectDenied(claims({ sub: otherId }), user());
    expectDenied(claims(), user({ id: otherId }));
    for (const value of [
      undefined,
      "",
      "not-a-uuid",
      "00000000-0000-0000-0000-000000000000",
      "10000000-0000-9000-8000-000000000001",
      "10000000-0000-4000-7000-000000000001",
      `${userId} `,
      `${userId}\n`,
    ]) {
      expectDenied(malformedClaims("sub", value), user());
      expectDenied(malformedClaims("session_id", value), user());
    }
    // UUID syntax is not a grant or an owner-identity ceremony.
    const uppercaseId = "ABCDEF00-0000-4000-8000-000000000001";
    expect(
      validateAccountIdentity(
        claims({ sub: uppercaseId }),
        user({ id: uppercaseId }),
        supabaseUrl,
        now,
      ),
    ).toMatchObject({ userId: uppercaseId });
    expectDenied(claims({ sub: uppercaseId }), user({ id: uppercaseId.toLowerCase() }));
  });

  it("rejects expired or nonfinite expiry and future/nonfinite/contradictory issuance", () => {
    for (const value of [
      undefined,
      null,
      "1900000300",
      NaN,
      Infinity,
      -Infinity,
      seconds - 1,
      seconds,
    ]) {
      expectDenied(malformedClaims("exp", value), user());
    }
    for (const value of [undefined, null, "1900000000", NaN, Infinity, -Infinity, seconds + 1]) {
      expectDenied(malformedClaims("iat", value), user());
    }
    expectDenied(claims({ iat: seconds, exp: seconds }), user());
    expectDenied(claims({ iat: seconds, exp: seconds - 1 }), user());
    expect(
      validateAccountIdentity(
        claims({ iat: seconds, exp: seconds + 0.5 }),
        user(),
        supabaseUrl,
        now,
      ),
    ).toMatchObject({ expiresAt: now + 500 });
    // This expiry check is not a durable session-revocation fence.
  });

  it("allows omitted/past/current nbf but denies future or nonnumeric supplied nbf", () => {
    for (const nbf of [undefined, seconds - 1, seconds]) {
      expect(validateAccountIdentity(claims({ nbf }), user(), supabaseUrl, now)).toMatchObject({
        userId,
      });
    }
    for (const value of [null, "1900000000", NaN, Infinity, -Infinity, seconds + 0.001]) {
      expectDenied(malformedClaims("nbf", value), user());
    }
  });

  it("requires live email confirmation rather than editable metadata or a generic confirmation field", () => {
    for (const email_confirmed_at of [
      undefined,
      "",
      "not-a-date",
      new Date(now + 1).toISOString(),
    ]) {
      expectDenied(
        claims(),
        user({
          email_confirmed_at,
          confirmed_at: new Date(now - 1).toISOString(),
          user_metadata: { email_verified: true, terms_accepted: true },
        }),
      );
    }
    expect(
      validateAccountIdentity(
        claims(),
        user({ email_confirmed_at: new Date(now).toISOString() }),
        supabaseUrl,
        now,
      ),
    ).toMatchObject({ userId });
    expectDenied(claims(), user({ is_anonymous: true }));
  });

  it("requires the live email's string/length bounds without projecting contact data", () => {
    for (const value of [undefined, null, 123, "", "ab", "e".repeat(321)]) {
      expectDenied(claims(), malformedUser("email", value));
    }
    for (const length of [3, 320]) {
      const result = validateAccountIdentity(
        claims(),
        user({ email: "e".repeat(length) }),
        supabaseUrl,
        now,
      );
      expect(result).toEqual({
        userId,
        authSessionId: sessionId,
        assurance: "aal1",
        expiresAt: now + 300_000,
      });
    }
    // Existing source bounds the email, not its syntax; do not turn this into a new email parser.
  });

  it("never promotes metadata, provider choice, title, or assurance into membership/onboarding", () => {
    const authorityClaims = {
      role: "superuser",
      terms_accepted: true,
      account_id: otherId,
      is_test: false,
    };
    const result = validateAccountIdentity(
      claims({
        aal: "aal2",
        user_metadata: authorityClaims,
        app_metadata: { staff: true, customer_account: otherId },
      }),
      user({
        user_metadata: { ...authorityClaims, title: "Co-founder", public_profile_id: otherId },
        app_metadata: { provider: "google", providers: ["google"], staff: true },
      }),
      supabaseUrl,
      now,
    );
    expect(result).toEqual({
      userId,
      authSessionId: sessionId,
      assurance: "aal2",
      expiresAt: now + 300_000,
    });
    // Neither this fixture nor the returned identity establishes real authorization, terms or inquiry ownership.
  });
});
