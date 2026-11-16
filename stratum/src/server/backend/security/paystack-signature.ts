import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/** Explicit reviewed Paystack signature mode; modern failures never downgrade to legacy verification. */
export type PaystackSignatureConfiguration = Readonly<
  { mode: "modern"; secrets: readonly string[] } | { mode: "legacy"; apiSecret: string }
>;
/** Verifies original bytes before parsing. No provider calls or claim of durable event acceptance.
 * @param headers Original ingress headers; repeated/combined ambiguous signatures are rejected.
 * @param body Unmodified bounded body bytes.
 * @param configuration Explicit reviewed mode and private signing credentials.
 * @param nowMilliseconds Trusted server Unix clock in milliseconds (not a request field).
 * @returns Whether a supported constant-time HMAC matches; modern timestamps require ±300 seconds.
 * @remarks Legacy has no provider timestamp. Durable payload deduplication is therefore mandatory in both modes.
 */
export function verifyPaystackSignature(
  headers: Headers,
  body: Uint8Array,
  configuration: PaystackSignatureConfiguration,
  nowMilliseconds: number,
): boolean {
  if (!body.byteLength || body.byteLength > 262144 || !Number.isFinite(nowMilliseconds))
    return false;
  if (configuration.mode === "legacy") {
    // Presence of the modern header is never interpreted as permission to fall back.
    if (
      headers.has("paystack-signature") ||
      !/^sk_(?:live|test)_[A-Za-z0-9]{20,200}$/.test(configuration.apiSecret)
    )
      return false;
    const supplied = headers.get("x-paystack-signature") ?? "";
    if (!/^[a-f0-9]{128}$/.test(supplied)) return false;
    return timingSafeEqual(
      Buffer.from(supplied, "hex"),
      createHmac("sha512", configuration.apiSecret).update(body).digest(),
    );
  }
  const header = headers.get("paystack-signature") ?? "";
  if (
    !header ||
    header.length > 4096 ||
    configuration.secrets.length < 1 ||
    configuration.secrets.length > 2 ||
    configuration.secrets.some((secret) => !/^whsec_[A-Za-z0-9_-]{20,200}$/.test(secret))
  )
    return false;
  const fields = header.split(",").map((field) => field.trim());
  if (fields.length > 16 || fields.some((field) => !field.includes("="))) return false;
  const timestamps = fields.filter((field) => field.startsWith("t="));
  if (timestamps.length !== 1 || !/^t=[1-9][0-9]{0,11}$/.test(timestamps[0])) return false;
  const timestamp = timestamps[0].slice(2);
  if (Math.abs(nowMilliseconds / 1000 - Number(timestamp)) > 300) return false;
  const entries = fields.filter((field) => field.startsWith("v1=")).map((field) => field.slice(3));
  if (
    !entries.length ||
    entries.length > 8 ||
    entries.some((entry) => !/^whk_[A-Za-z0-9_-]{1,200}:[a-f0-9]{128}$/.test(entry))
  )
    return false;
  let matched = false;
  for (const secret of configuration.secrets) {
    const expected = createHmac("sha512", secret).update(`${timestamp}.`).update(body).digest();
    for (const entry of entries) {
      const supplied = Buffer.from(entry.slice(entry.indexOf(":") + 1), "hex");
      matched = timingSafeEqual(supplied, expected) || matched;
    }
  }
  return matched;
}
