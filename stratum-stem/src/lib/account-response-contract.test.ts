import { describe, expect, it } from "vitest";
import {
  ACCOUNT_RESEND_MESSAGE,
  AccountResponseInvalid,
  accountCommandEndpoint,
  validateAccountPreparation,
  validateAccountReply,
  type AccountCommand,
} from "./account-response-contract";

const nonce = "n".repeat(43);
const origins = {
  appOrigin: "https://public.example",
  supabaseOrigin: "https://project.supabase.co",
};
const identity = { state: "identity_verified", next: "/account" };
function googleUrl() {
  const callback = new URL("/auth/callback", origins.appOrigin);
  callback.searchParams.set("binding", nonce);
  callback.searchParams.set("sb_flow_id", "flow_1234");
  const url = new URL("/auth/v1/authorize", origins.supabaseOrigin);
  url.searchParams.set("provider", "google");
  url.searchParams.set("redirect_to", callback.href);
  url.searchParams.set("code_challenge", "c".repeat(43));
  url.searchParams.set("code_challenge_method", "s256");
  return url;
}

describe("public account response protocol (source; execution deferred)", () => {
  it("maps fixed own commands, not inherited property names", () => {
    expect(accountCommandEndpoint("callback")).toBe("/auth/callback");
    expect(accountCommandEndpoint("resend")).toBe("/api/account/resend");
    for (const name of ["constructor", "toString", "__proto__", "unknown"])
      expect(() => accountCommandEndpoint(name as AccountCommand)).toThrow(AccountResponseInvalid);
  });
  it("requires the actual hexadecimal CAPTCHA binding and exact preparation fields", () => {
    const prepared = {
      csrf: `${nonce}.${nonce}`,
      captchaSiteKey: "s".repeat(20),
      captchaBinding: "a".repeat(64),
    };
    expect(validateAccountPreparation(200, prepared)).toEqual(prepared);
    for (const body of [
      null,
      [],
      {},
      { ...prepared, captchaBinding: nonce },
      { ...prepared, captchaBinding: "A".repeat(64) },
      { ...prepared, code: "never-accepted" },
      { ...prepared, csrf: nonce },
    ])
      expect(() => validateAccountPreparation(200, body)).toThrow(AccountResponseInvalid);
    expect(() => validateAccountPreparation(202, prepared)).toThrow(AccountResponseInvalid);
  });
  it("accepts identity success only for password/callback at 200 with a fixed destination", () => {
    for (const command of ["password", "callback"] as const) {
      expect(validateAccountReply(command, 200, identity)).toEqual(identity);
      for (const body of [
        { ...identity, next: "https://hostile.invalid" },
        { ...identity, user: {} },
        { state: "identity_verified" },
      ])
        expect(() => validateAccountReply(command, 200, body)).toThrow(AccountResponseInvalid);
      expect(() => validateAccountReply(command, 202, identity)).toThrow(AccountResponseInvalid);
    }
    for (const command of ["google", "signup", "resend", "logout"] as const)
      expect(() => validateAccountReply(command, 200, identity)).toThrow(AccountResponseInvalid);
  });
  it("does not mistake confirmation or cleanup for customer onboarding", () => {
    const body = {
      state: "confirmation_requested",
      message:
        "If signup can proceed, use the confirmation email in this browser within ten minutes. No customer account or terms acceptance has been created.",
    };
    expect(validateAccountReply("signup", 202, body)).toEqual({ state: "confirmation_requested" });
    expect(() => validateAccountReply("signup", 200, body)).toThrow(AccountResponseInvalid);
    expect(() => validateAccountReply("signup", 202, { ...body, accountCreated: true })).toThrow(
      AccountResponseInvalid,
    );
    for (const cleanup of ["provider_acknowledged", "unknown"] as const) {
      const reply = { error: "Account access could not be completed.", cleanup };
      expect(validateAccountReply("callback", 503, reply)).toEqual({
        state: "cleanup",
        provider: cleanup,
      });
      expect(() => validateAccountReply("google", 503, reply)).toThrow(AccountResponseInvalid);
      expect(() => validateAccountReply("logout", 503, reply)).toThrow(AccountResponseInvalid);
    }
  });
  it("accepts only the exact resend acknowledgement without claiming delivery or onboarding", () => {
    const body = { state: "confirmation_requested", message: ACCOUNT_RESEND_MESSAGE };
    expect(validateAccountReply("resend", 202, body)).toEqual({ state: "confirmation_requested" });
    for (const status of [200, 201, 204, 400, 503])
      expect(() => validateAccountReply("resend", status, body)).toThrow(AccountResponseInvalid);
    for (const invalid of [
      null,
      [],
      {},
      { state: "confirmation_requested" },
      { ...body, state: "identity_verified" },
      { ...body, message: "Email delivered." },
      { ...body, delivered: true },
      { ...body, accountCreated: true },
      { ...body, termsAccepted: true },
      Object.create(body),
    ])
      expect(() => validateAccountReply("resend", 202, invalid)).toThrow(AccountResponseInvalid);
    const signup = {
      state: "confirmation_requested",
      message:
        "If signup can proceed, use the confirmation email in this browser within ten minutes. No customer account or terms acceptance has been created.",
    };
    expect(() => validateAccountReply("resend", 202, signup)).toThrow(AccountResponseInvalid);
    for (const command of ["password", "signup", "google", "callback", "logout"] as const)
      expect(() => validateAccountReply(command, 202, body)).toThrow(AccountResponseInvalid);
    expect(ACCOUNT_RESEND_MESSAGE).toContain(
      "newest confirmation email in this browser within ten minutes",
    );
    expect(ACCOUNT_RESEND_MESSAGE).toContain("Delivery is not confirmed.");
    expect(ACCOUNT_RESEND_MESSAGE).toContain(
      "No customer account or terms acceptance has been created.",
    );
  });
  it("distinguishes resend denial, acknowledged cleanup and unknown provider outcome", () => {
    for (const cleanup of ["provider_acknowledged", "unknown"] as const) {
      const body = { error: "Account access could not be completed.", cleanup };
      expect(validateAccountReply("resend", 503, body)).toEqual({
        state: "cleanup",
        provider: cleanup,
      });
      expect(() => validateAccountReply("resend", 202, body)).toThrow(AccountResponseInvalid);
      expect(() => validateAccountReply("resend", 503, { ...body, delivered: true })).toThrow(
        AccountResponseInvalid,
      );
    }
    for (const status of [400, 401, 403, 405, 409, 413, 415, 429, 503]) {
      const error =
        status === 503
          ? "Account access is unavailable."
          : "This account request could not be accepted.";
      expect(validateAccountReply("resend", status, { error })).toEqual({ state: "denied" });
    }
    for (const invalid of [
      { error: "private provider detail" },
      { error: "Account access could not be completed.", cleanup: "acknowledged" },
      {
        error: "Session access is denied, but provider logout is not confirmed.",
        sessionDenied: true,
        provider: "unknown",
      },
    ])
      expect(() => validateAccountReply("resend", 503, invalid)).toThrow(AccountResponseInvalid);
  });
  it("requires consistent logout acknowledgement or explicitly unknown provider outcome", () => {
    const signedOut = {
      state: "signed_out",
      sessionDenied: true,
      provider: "acknowledged",
      next: "/login",
    };
    expect(validateAccountReply("logout", 200, signedOut)).toEqual(signedOut);
    for (const body of [
      { ...signedOut, sessionDenied: false },
      { ...signedOut, provider: "unknown" },
      { ...signedOut, next: "/account" },
    ])
      expect(() => validateAccountReply("logout", 200, body)).toThrow(AccountResponseInvalid);
    const uncertain = {
      error: "Session access is denied, but provider logout is not confirmed.",
      sessionDenied: true,
      provider: "unknown",
    };
    expect(validateAccountReply("logout", 503, uncertain)).toEqual({
      state: "logout_unconfirmed",
      sessionDenied: true,
      provider: "unknown",
    });
    expect(() => validateAccountReply("callback", 503, uncertain)).toThrow(AccountResponseInvalid);
    expect(() =>
      validateAccountReply("logout", 503, { ...uncertain, sessionDenied: false }),
    ).toThrow(AccountResponseInvalid);
  });
  it("allows only exact generic denial messages at denial statuses", () => {
    expect(
      validateAccountReply("callback", 403, {
        error: "This account request could not be accepted.",
      }),
    ).toEqual({ state: "denied" });
    expect(
      validateAccountReply("callback", 503, { error: "Account access is unavailable." }),
    ).toEqual({ state: "denied" });
    for (const [status, body] of [
      [200, { error: "This account request could not be accepted." }],
      [403, { error: "provider details" }],
      [403, { error: "This account request could not be accepted.", state: "identity_verified" }],
    ] as const)
      expect(() => validateAccountReply("callback", status, body)).toThrow(AccountResponseInvalid);
  });
  it("requires independently trusted Google origins and exact callback fields", () => {
    const url = googleUrl();
    expect(
      validateAccountReply("google", 200, { state: "provider_redirect", url: url.href }, origins),
    ).toEqual({ state: "provider_redirect", url: url.href });
    expect(() =>
      validateAccountReply("google", 200, { state: "provider_redirect", url: url.href }),
    ).toThrow(AccountResponseInvalid);
    const mutations = [
      (value: URL) => {
        value.hostname = "hostile.invalid";
      },
      (value: URL) => {
        value.pathname = "/another";
      },
      (value: URL) => {
        value.username = "untrusted";
      },
      (value: URL) => {
        value.hash = "fragment";
      },
      (value: URL) => {
        value.searchParams.append("provider", "google");
      },
      (value: URL) => {
        value.searchParams.set("code_challenge_method", "plain");
      },
      (value: URL) => {
        value.searchParams.set("code_challenge", "short");
      },
      (value: URL) => {
        value.searchParams.set("redirect_to", "https://hostile.invalid/auth/callback");
      },
      (value: URL) => {
        const callback = new URL(value.searchParams.get("redirect_to")!);
        callback.searchParams.set("next", "/admin");
        value.searchParams.set("redirect_to", callback.href);
      },
      (value: URL) => {
        const callback = new URL(value.searchParams.get("redirect_to")!);
        callback.searchParams.append("binding", nonce);
        value.searchParams.set("redirect_to", callback.href);
      },
    ];
    for (const mutate of mutations) {
      const hostile = googleUrl();
      mutate(hostile);
      expect(() =>
        validateAccountReply(
          "google",
          200,
          { state: "provider_redirect", url: hostile.href },
          origins,
        ),
      ).toThrow(AccountResponseInvalid);
    }
  });
});
