const NONCE = /^[A-Za-z0-9+/]{32}$/;

/** Build a nonce-bound policy; hosted Auth and SQL remain server-side.
 * @param nonce Request nonce: 32 base64 characters; invalid input throws before headers are returned.
 * @param development Enables existing local development script/WebSocket exceptions only.
 * @param captchaLogin Allows the fixed Cloudflare challenge frame/connection on the configured login page.
 * @returns Browser security and no-store headers without granting application access.
 */
export function foundationHeaders(
  nonce: string,
  development = false,
  captchaLogin = false,
): Record<string, string> {
  if (!NONCE.test(nonce)) throw new Error("Invalid security nonce.");
  const csp = [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${captchaLogin ? " https://challenges.cloudflare.com" : ""}${development ? " ws://127.0.0.1:* ws://localhost:*" : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    captchaLogin ? "frame-src https://challenges.cloudflare.com" : "frame-src 'none'",
    "worker-src 'none'",
    "script-src-attr 'none'",
    ...(development ? [] : ["style-src-attr 'none'"]),
  ].join("; ");
  return {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Netlify-CDN-Cache-Control": "no-store",
  };
}
