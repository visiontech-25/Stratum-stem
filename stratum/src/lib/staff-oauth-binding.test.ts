import { describe, expect, it } from "vitest";
import {
  newStaffOAuthBinding,
  requireStaffOAuthBinding,
  staffCallbackOutcome,
  staffCallbackParameters,
  STAFF_OAUTH_LIFETIME_SECONDS,
} from "./staff-oauth-binding";

const now = Date.UTC(2026, 10, 6, 9);
const secret = "synthetic-oauth-binding-secret-only";
const flow = "flow_source_test_01";
const context = {
  appOrigin: "https://staff.example.invalid",
  supabaseUrl: "https://auth.example.invalid",
};
const pkceDigest = "d".repeat(43);
describe("browser-bound supported OAuth flow", () => {
  it("requires the exact flow, signature and ten-minute window", () => {
    const cookie = newStaffOAuthBinding(flow, pkceDigest, context, secret, now);
    expect(STAFF_OAUTH_LIFETIME_SECONDS).toBe(600);
    expect(
      requireStaffOAuthBinding(
        cookie,
        flow,
        context,
        secret,
        now + STAFF_OAUTH_LIFETIME_SECONDS * 1000 - 1,
      ),
    ).toEqual({ pkceDigest, issuedAt: now });
    expect(() =>
      requireStaffOAuthBinding(
        cookie,
        flow,
        context,
        secret,
        now + STAFF_OAUTH_LIFETIME_SECONDS * 1000,
      ),
    ).toThrow();
    expect(() => requireStaffOAuthBinding(cookie, flow, context, secret, now - 1)).toThrow();
    expect(() => requireStaffOAuthBinding(cookie, "other_flow", context, secret, now)).toThrow();
    expect(() => requireStaffOAuthBinding(cookie, flow, context, "wrong-secret", now)).toThrow();
    expect(() => requireStaffOAuthBinding(cookie + "x", flow, context, secret, now)).toThrow();
    expect(() => requireStaffOAuthBinding(undefined, flow, context, secret, now)).toThrow();
    expect(() => newStaffOAuthBinding("bad", pkceDigest, context, secret, now)).toThrow();
  });
  it("rejects another site's binding, another Auth origin, altered PKCE bytes and old flow-only cookies", () => {
    const cookie = newStaffOAuthBinding(flow, pkceDigest, context, secret, now);
    for (const changed of [
      { ...context, appOrigin: "https://other-staff.example.invalid" },
      { ...context, supabaseUrl: "https://other-auth.example.invalid" },
    ])
      expect(() => requireStaffOAuthBinding(cookie, flow, changed, secret, now)).toThrow();
    expect(() =>
      requireStaffOAuthBinding(
        cookie.replace(pkceDigest, "e".repeat(43)),
        flow,
        context,
        secret,
        now,
      ),
    ).toThrow();
    expect(() =>
      requireStaffOAuthBinding(
        `v1.${flow}.${now / 1000}.${"a".repeat(43)}`,
        flow,
        context,
        secret,
        now,
      ),
    ).toThrow();
    for (const invalid of ["", "a".repeat(42), "a".repeat(44), "/".repeat(43)]) {
      expect(() => newStaffOAuthBinding(flow, invalid, context, secret, now)).toThrow();
    }
  });
  it("projects a bounded provider failure without retaining its untrusted message", () => {
    const base = "https://admin.example.invalid/auth/callback";
    expect(staffCallbackOutcome(new URL(`${base}?code=source_code&sb_flow_id=${flow}`))).toEqual({
      kind: "exchange",
      code: "source_code",
      flowId: flow,
    });
    for (const description of ["User cancelled", "<script>untrusted</script>", "x".repeat(1024)]) {
      const parameters = new URLSearchParams({
        error: "access_denied",
        error_code: "provider_denied",
        error_description: description,
        sb_flow_id: flow,
      });
      expect(staffCallbackOutcome(new URL(`${base}?${parameters}`))).toEqual({
        kind: "provider-error",
        flowId: flow,
      });
    }
    expect(staffCallbackOutcome(new URL(`${base}?error=access_denied`))).toEqual({
      kind: "provider-error",
    });
  });
  it.each([
    "error=",
    "error_description=cancelled",
    "error_code=denied",
    "error=access_denied&code=one",
    "error=access_denied&error=access_denied",
    "error=access_denied&error_description=one&error_description=two",
    "error=access_denied&error_code=one&error_code=two",
    `error=access_denied&sb_flow_id=${flow}&sb_flow_id=${flow}`,
    "error=access_denied&next=/mfa",
    "error=access_denied&sb_flow_id=short",
    "error=access_denied&error_description=%00",
    "error=access_denied&error_description=%0a",
    "error=access_denied&error_code=",
    `error=${"a".repeat(65)}`,
    `error=access_denied&error_code=${"a".repeat(65)}`,
    `error=access_denied&error_description=${"a".repeat(1025)}`,
    `error=access_denied&error_description=${"a".repeat(4097)}`,
    "error=access_denied#secret",
  ])("rejects ambiguous or malformed provider-error parameters (%#)", (query) => {
    expect(() =>
      staffCallbackOutcome(new URL(`https://admin.example.invalid/auth/callback?${query}`)),
    ).toThrow();
  });
  it("accepts only one bounded code and exact SDK flow ID; no caller-selected destinations", () => {
    const url = new URL(
      `https://admin.example.invalid/auth/callback?code=source_code&sb_flow_id=${flow}`,
    );
    expect(staffCallbackParameters(url)).toEqual({ code: "source_code", flowId: flow });
    for (const query of [
      `code=one&code=two&sb_flow_id=${flow}`,
      `code=one&sb_flow_id=${flow}&sb_flow_id=${flow}`,
      `code=one&sb_flow_id=${flow}&next=https://other.example.invalid`,
      `code=one`,
      `error=denied&sb_flow_id=${flow}`,
      `code=${"a".repeat(2049)}&sb_flow_id=${flow}`,
      `code=one&sb_flow_id=short`,
    ])
      expect(() =>
        staffCallbackParameters(new URL(`https://admin.example.invalid/auth/callback?${query}`)),
      ).toThrow();
  });
});
