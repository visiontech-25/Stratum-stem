import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openAccountHandoff, sealAccountHandoff } from "./account-callback-handoff";
import { AccountRequestDenied } from "./account-request-security";

const secret = "s".repeat(64);
const origin = "https://public.example";
const now = 1_793_966_400_000;
const parameters = { code: "code_1234", flowId: "flow_1234", binding: "b".repeat(43) };
// Synthetic local envelope construction exercises authenticated malformed plaintext.
// It is not a provider session, real identity or replay-store fixture.
function envelope(value: unknown): string {
  const domain = "stratum-account-callback-handoff-v1";
  const key = createHmac("sha256", secret).update(domain).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${domain}:${origin}`));
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    bytes.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
  ].join(".");
}

describe("encrypted account callback handoff (source; execution deferred)", () => {
  it("round-trips only bounded parameters, with independent randomized envelopes", () => {
    const first = sealAccountHandoff(parameters, secret, origin, now);
    const second = sealAccountHandoff(parameters, secret, origin, now);
    expect(first).not.toBe(second);
    expect(first).not.toContain(parameters.code);
    expect(openAccountHandoff(first, secret, origin, now)).toEqual(parameters);
    expect(openAccountHandoff(first, secret, origin, now + 119_999)).toEqual(parameters);
  });
  it("binds origin and key, rejects future timestamps and expires at two minutes", () => {
    const token = sealAccountHandoff(parameters, secret, origin, now);
    for (const [key, host, time] of [
      ["x".repeat(64), origin, now],
      [secret, "https://other.example", now],
      [secret, origin, now - 1],
      [secret, origin, now + 120_000],
      [secret, origin, Number.NaN],
    ] as const)
      expect(() => openAccountHandoff(token, key, host, time)).toThrow(AccountRequestDenied);
  });
  it("rejects tampering in every authenticated component and extra token segments", () => {
    const token = sealAccountHandoff(parameters, secret, origin, now);
    for (const index of [1, 2, 3]) {
      const parts = token.split(".");
      parts[index] = (parts[index][0] === "A" ? "B" : "A") + parts[index].slice(1);
      expect(() => openAccountHandoff(parts.join("."), secret, origin, now)).toThrow(
        AccountRequestDenied,
      );
    }
    for (const value of [
      undefined,
      "",
      token + ".extra",
      token.replace(/^v1\./, "v2."),
      "x".repeat(3601),
    ])
      expect(() => openAccountHandoff(value, secret, origin, now)).toThrow(AccountRequestDenied);
  });
  it("rejects noncanonical base64url encoding even when it decodes to the same tag", () => {
    const parts = sealAccountHandoff(parameters, secret, origin, now).split(".");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = parts[3].slice(-1);
    parts[3] = parts[3].slice(0, -1) + alphabet[alphabet.indexOf(last) + 1];
    expect(() => openAccountHandoff(parts.join("."), secret, origin, now)).toThrow(
      AccountRequestDenied,
    );
  });
  it("rejects authenticated wrong plaintext shapes, fields, bounds and timestamps", () => {
    const valid = { ...parameters, issuedAt: now };
    for (const value of [
      null,
      [],
      {},
      { ...valid, next: "/account" },
      { ...valid, code: "" },
      { ...valid, code: "a".repeat(2049) },
      { ...valid, flowId: "short" },
      { ...valid, binding: "short" },
      { ...valid, issuedAt: -1 },
      { ...valid, issuedAt: now + 1 },
      { ...valid, issuedAt: now + 0.5 },
      { ...valid, issuedAt: String(now) },
    ])
      expect(() => openAccountHandoff(envelope(value), secret, origin, now)).toThrow(
        AccountRequestDenied,
      );
  });
  it("also rejects invalid fields and times before sealing", () => {
    for (const value of [
      { ...parameters, code: "bad/code" },
      { ...parameters, flowId: "short" },
      { ...parameters, binding: "bad" },
    ])
      expect(() => sealAccountHandoff(value, secret, origin, now)).toThrow(AccountRequestDenied);
    expect(() => sealAccountHandoff(parameters, secret, origin, -1)).toThrow(AccountRequestDenied);
  });
});
