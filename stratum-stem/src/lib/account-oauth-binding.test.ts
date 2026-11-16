import { describe, expect, it } from "vitest";
import { accountCallbackOutcome } from "./account-oauth-binding";

// Authored, NOT RUN. Pure parsing is not provider redirects, signed ownership or browser evidence.
const base = "https://public.example.invalid/auth/callback";
const flowId = "synthetic_flow_01";
const binding = "b".repeat(43);

describe("public callback success/error discrimination", () => {
  it("keeps successful staging separate from error-only denial", () => {
    const parameters = new URLSearchParams({ code: "synthetic_code", sb_flow_id: flowId, binding });
    expect(accountCallbackOutcome(new URL(`${base}?${parameters}`))).toEqual({
      kind: "stage",
      code: "synthetic_code",
      flowId,
      binding,
    });
    expect(accountCallbackOutcome(new URL(`${base}?error=access_denied`))).toEqual({
      kind: "provider-error",
    });
  });
  it("returns only complete binding fields and never the upstream error text", () => {
    for (const description of ["User cancelled", "<script>untrusted</script>", "x".repeat(1024)]) {
      const parameters = new URLSearchParams({
        error: "access_denied",
        error_code: "provider_denied",
        error_description: description,
        sb_flow_id: flowId,
        binding,
      });
      expect(accountCallbackOutcome(new URL(`${base}?${parameters}`))).toEqual({
        kind: "provider-error",
        bound: { flowId, binding },
      });
    }
  });
  it.each([
    "error=",
    "error_description=cancelled",
    "error_code=denied",
    "error=access_denied&code=one",
    "error=access_denied&error=access_denied",
    "error=access_denied&error_code=one&error_code=two",
    "error=access_denied&error_description=one&error_description=two",
    "error=access_denied&next=/account",
    `error=access_denied&sb_flow_id=${flowId}`,
    `error=access_denied&binding=${binding}`,
    `error=access_denied&sb_flow_id=${flowId}&binding=short`,
    `error=access_denied&sb_flow_id=short&binding=${binding}`,
    `error=access_denied&sb_flow_id=${flowId}&binding=${binding}&binding=${binding}`,
    `error=access_denied&sb_flow_id=${flowId}&sb_flow_id=${flowId}&binding=${binding}`,
    "error=access_denied&error_description=%00",
    "error=access_denied&error_description=%0a",
    `error=${"a".repeat(65)}`,
    `error=access_denied&error_code=${"a".repeat(65)}`,
    `error=access_denied&error_description=${"a".repeat(1025)}`,
    `error=access_denied&error_description=${"a".repeat(4097)}`,
    "error=access_denied#secret",
  ])("rejects mixed, duplicated, partial, extra or oversized input (%#)", (query) => {
    expect(() => accountCallbackOutcome(new URL(`${base}?${query}`))).toThrow();
  });
});
