import { describe, expect, it } from "vitest";
import { foundationHeaders } from "./security-headers";

const nonce = "a".repeat(32);

describe("M0 enforced response headers", () => {
  it("permits only Cloudflare CAPTCHA frames/connections on eligible login documents", () => {
    const csp = foundationHeaders(nonce, false, true)["Content-Security-Policy"];
    expect(csp).toContain("frame-src https://challenges.cloudflare.com;");
    expect(csp).toContain("connect-src 'self' https://challenges.cloudflare.com;");
    expect(csp).toContain("style-src-attr 'none'");
    expect(csp).not.toContain("'unsafe-inline'");
    expect(foundationHeaders(nonce)["Content-Security-Policy"]).not.toContain("cloudflare");
  });
  it("bounds production scripts and styles without blanket unsafe directives", () => {
    const headers = foundationHeaders(nonce);
    const csp = headers["Content-Security-Policy"];
    expect(csp).toContain(`'nonce-${nonce}'`);
    expect(csp).toContain("'strict-dynamic'");
    for (const directive of [
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "script-src-attr 'none'",
      "style-src-attr 'none'",
    ])
      expect(csp).toContain(directive);
    for (const forbidden of ["'unsafe-inline'", "'unsafe-eval'", "https:", "*"])
      expect(csp).not.toContain(forbidden);
  });
  it("prevents caching a request-specific nonce response", () => {
    const headers = foundationHeaders(nonce);
    expect(headers["Cache-Control"]).toContain("no-store");
    expect(headers["CDN-Cache-Control"]).toBe("no-store");
    expect(headers["Netlify-CDN-Cache-Control"]).toBe("no-store");
    expect(headers["X-Robots-Tag"]).toContain("noindex");
    expect(headers["Referrer-Policy"]).toBe("no-referrer");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers).not.toHaveProperty("Strict-Transport-Security");
  });
  it("restricts development exceptions to the development build", () => {
    expect(foundationHeaders(nonce, true)["Content-Security-Policy"]).toContain("'unsafe-eval'");
    expect(foundationHeaders(nonce, true)["Content-Security-Policy"]).toContain("ws://127.0.0.1:*");
    expect(foundationHeaders(nonce)["Content-Security-Policy"]).not.toContain("ws:");
  });
  it("rejects malformed or injectable nonce input", () => {
    for (const value of ["", "short", `${nonce}'; script-src *`, "\r\nInjected: value"])
      expect(() => foundationHeaders(value)).toThrow("Invalid security nonce");
  });
});
