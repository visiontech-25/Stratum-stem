import { describe, expect, it, vi } from "vitest";
import { accountNetworkAddress } from "./account-network";
import { AccountRequestDenied } from "./account-request-security";

// Authored, NOT RUN: actual IP validation and URL canonicalization with local Web Request fixtures.
// Choosing a header or supplying a reserved address does not establish reviewed ingress or prevent origin bypass.
const header = "x-reviewed-client-ip";
function request(value?: string, extra: HeadersInit = {}) {
  const headers = new Headers(extra);
  if (value !== undefined) headers.set(header, value);
  return new Request("https://public.example/auth/password", { method: "POST", headers });
}
function denied(input: Request, selectedHeader = header) {
  let failure: unknown;
  try {
    accountNetworkAddress(input, selectedHeader);
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(AccountRequestDenied);
  expect(failure).toMatchObject({
    name: "AccountRequestDenied",
    status: 503,
    message: "This account request could not be accepted.",
  });
  expect(failure).not.toHaveProperty("cause");
  expect(String(failure)).not.toContain("synthetic-private");
}

const ipv6 = [
  ["2001:0DB8:0000:0000:0000:0000:0000:0001", "2001:db8::1"],
  ["2001:db8:0:1:0:0:0:1", "2001:db8:0:1::1"],
  ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"],
  ["::", "::"],
  ["::1", "::1"],
  ["::ffff:192.0.2.1", "::ffff:c000:201"],
  ["0000:0000:0000:0000:0000:FFFF:C000:0201", "::ffff:c000:201"],
  ["2001:db8:1234:5678:90ab:cdef:192.0.2.1", "2001:db8:1234:5678:90ab:cdef:c000:201"],
] as const;

describe("configured public network-address boundary (authored, NOT RUN)", () => {
  it.each(["192.0.2.1", "198.51.100.20", "203.0.113.255", "0.0.0.0", "255.255.255.255"])(
    "returns valid IPv4 %s unchanged",
    (value) => {
      expect(accountNetworkAddress(request(value), header)).toBe(value);
    },
  );
  it.each(ipv6)("canonicalizes IPv6 %s to %s", (value, expected) => {
    const canonical = accountNetworkAddress(request(value), header);
    expect(canonical).toBe(expected);
    expect(accountNetworkAddress(request(canonical), header)).toBe(expected);
  });
  it.each([
    undefined,
    "",
    "unknown",
    "synthetic-private-host.invalid",
    "192.0.2",
    "192.0.2.256",
    "192.00.2.1",
    "0xc0000201",
    "3221225985",
    "192.0.2.1:443",
    "[2001:db8::1]",
    "[2001:db8::1]:443",
    "2001:db8:::1",
    "2001:db8::1::2",
    "2001:db8:0:0:0:0:0:0:1",
    "2001:db8::g",
    "192.0.2.1, 198.51.100.1",
    "2001:db8::1, 192.0.2.1",
    "for=192.0.2.1",
    "https://192.0.2.1/",
    "192.0.2.1/32",
    "2001:db8::1/128",
    "x".repeat(46),
  ])("fails closed on missing or malformed configured value %j", (value) => {
    denied(request(value));
  });
  it.each(["fe80::1%eth0", "fe80::1%1"])("sanitizes URL refusal of scoped address %s", (value) => {
    // node:net may recognize a zone suffix; a Web URL host cannot admit it as the canonical network key.
    denied(request(value));
  });
  it.each(["x-forwarded-for", "x-real-ip", "cf-connecting-ip", "forwarded"])(
    "does not use %s as a fallback for an absent configured header",
    (alternate) => {
      denied(
        request(undefined, {
          [alternate]: alternate === "forwarded" ? "for=192.0.2.1" : "192.0.2.1",
        }),
      );
    },
  );
  it("ignores other address and forwarding headers when the configured value is valid", () => {
    const input = request("192.0.2.1", {
      "x-forwarded-for": "198.51.100.1, 203.0.113.1",
      "x-real-ip": "198.51.100.2",
      "cf-connecting-ip": "203.0.113.2",
      forwarded: "for=198.51.100.3",
    });
    expect(accountNetworkAddress(input, header)).toBe("192.0.2.1");
  });
  it("does not fall back when the configured value is malformed but another address is valid", () => {
    denied(
      request("synthetic-private-invalid", {
        "x-real-ip": "192.0.2.1",
        "x-forwarded-for": "198.51.100.1",
      }),
    );
  });
  it("reads the explicitly selected header with normal case-insensitive Headers semantics", () => {
    const input = new Request("https://public.example/auth/password", {
      headers: { "X-Reviewed-Client-IP": "192.0.2.1", "X-Other-Reviewed-IP": "198.51.100.1" },
    });
    expect(accountNetworkAddress(input, header)).toBe("192.0.2.1");
    expect(accountNetworkAddress(input, "X-OTHER-REVIEWED-IP")).toBe("198.51.100.1");
  });
  it("rejects native duplicate configured headers combined into a list", () => {
    const headers = new Headers();
    headers.append(header, "192.0.2.1");
    headers.append(header, "198.51.100.1");
    denied(new Request("https://public.example/auth/password", { headers }));
  });
  it.each([" 192.0.2.1 ", "\t2001:db8::1\t"])(
    "does not claim to detect whitespace already normalized by Web Headers: %j",
    (value) => {
      const input = request(value);
      expect(input.headers.get(header)).toBe(value.trim());
      expect(accountNetworkAddress(input, header)).toBe(value.trim());
      // Raw ingress copies and overwritten-header provenance cannot be inspected by this helper.
    },
  );
  it.each([" 192.0.2.1", "192.0.2.1 ", "\t2001:db8::1", "2001:db8::1\t"])(
    "rejects surrounding whitespace that actually reaches the helper: %j",
    (value) => {
      const get = vi.fn<(name: string) => string>(() => value);
      denied({ headers: { get } } as unknown as Request);
      expect(get).toHaveBeenCalledExactlyOnceWith(header);
      // A narrow synthetic header-read seam, not native Headers or an ingress simulation.
    },
  );
});
