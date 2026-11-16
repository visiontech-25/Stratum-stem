const NONCE = /^[A-Za-z0-9+/]{32}$/;

/** Builds a nonce-bound policy with CAPTCHA or exact reviewed media sources on eligible documents.
 * @param mediaHosts Exact reviewed raster hosts for pages with video players; null denies media frames.
 * @param profileHosts Independent reviewed profile-photo hosts; these never enable video frames.
 * @param inquiryDocument Allows only the fixed CAPTCHA frame origin alongside independently reviewed media frames.
 * @returns Security response headers. A permissive source list establishes no provider playback.
 */
export function foundationHeaders(
  nonce: string,
  development = false,
  accountInitiationDocument = false,
  mediaHosts: readonly string[] | null = null,
  profileHosts: readonly string[] | null = null,
  inquiryDocument = false,
): Record<string, string> {
  for (const hosts of [mediaHosts, profileHosts])
    if (
      hosts &&
      (hosts.length > 20 ||
        hosts.some((host) => !/^[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,63}$/.test(host)))
    )
      throw new Error("Invalid public image CSP hosts.");
  const imageHosts = [...new Set([...(mediaHosts ?? []), ...(profileHosts ?? [])])];
  if (!NONCE.test(nonce)) throw new Error("Invalid security nonce.");
  const csp = [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${development ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    `img-src 'self' data:${imageHosts.map((host) => ` https://${host}`).join("")}`,
    "font-src 'self'",
    `connect-src 'self'${development ? " ws://127.0.0.1:* ws://localhost:*" : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    accountInitiationDocument || inquiryDocument || mediaHosts
      ? `frame-src${accountInitiationDocument || inquiryDocument ? " https://challenges.cloudflare.com" : ""}${mediaHosts ? " https://www.youtube.com https://player.vimeo.com https://www.tiktok.com" : ""}`
      : "frame-src 'none'",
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
