import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Brevo transactional message identifier; bounded printable opaque value, never an access credential. */
export const brevoMessageId = z
  .string()
  .min(1)
  .max(320)
  .regex(/^[\x21-\x7e]+$/);
/** Server-only Brevo API credential syntax; no invented provider-key prefix or SMTP-password fallback. */
export const brevoApiKey = z
  .string()
  .min(20)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);
/** Dedicated custom-header webhook token; never a Supabase, SMTP, dispatch or API credential. */
export const brevoWebhookToken = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);

const kinds = {
  request: "provider_accepted",
  delivered: "provider_delivered",
  hard_bounce: "bounced",
  spam: "complained",
  blocked: "failed",
  error: "failed",
  invalid_email: "failed",
} as const;
const envelope = z.object({
  event: z.enum([
    "request",
    "delivered",
    "hard_bounce",
    "spam",
    "blocked",
    "error",
    "invalid_email",
  ]),
  "message-id": brevoMessageId,
  ts: z.number().int().positive().max(253402300799),
  "X-Mailin-custom": z.string().min(1).max(256),
});

/** Maps a Brevo opaque message ID into the existing UUID evidence slot, without another database store.
 * @param messageId Exact bounded provider identifier returned by Brevo or authenticated callback.
 * @returns Stable domain-separated SHA-256-derived UUID (version 8); not a provider-issued UUID.
 * @remarks Existing uniqueness/binding checks fail closed on conflicts. No raw ID, recipient or body is persisted.
 * This is a 122-bit identifier binding, not a full-payload integrity digest or provider authentication.
 */
export function brevoProviderBinding(messageId: string): string {
  const digest = createHash("sha256")
    .update("brevo-message-binding-v1:")
    .update(brevoMessageId.parse(messageId))
    .digest();
  digest[6] = (digest[6] & 15) | 128;
  digest[8] = (digest[8] & 63) | 128;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Checks the deliberately configured Brevo custom callback header; no unsupported signature scheme.
 * @param headers Incoming callback headers; configure x-brevo-webhook with the dedicated secret in Brevo.
 * @param token Exact reviewed callback token, 43–128 base64url characters.
 * @throws {Error} On missing/malformed/mismatched token. TLS/header secrecy and provider setup require review.
 * @remarks Brevo's documented custom headers are bearer authentication, not timestamped raw-body HMAC.
 * Native event deduplication and immutable attempt correlation independently constrain replay; no send is authorized.
 */
export function verifyBrevoWebhook(headers: Headers, token: string): void {
  const expected = brevoWebhookToken.parse(token),
    supplied = headers.get("x-brevo-webhook") ?? "";
  if (
    !brevoWebhookToken.safeParse(supplied).success ||
    supplied.length !== expected.length ||
    !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
  )
    throw new Error("Mail evidence unavailable.");
}

/** Reduces an authenticated Brevo transactional callback to minimal correlation/type/time evidence.
 * @param payload Parsed bounded callback object, authenticated before this function is called.
 * @param now Current milliseconds; future timestamps over five minutes are denied, old retries stay deduplicable.
 * @returns Provider UUID binding, deterministic semantic event ID, event kind/time and custom correlation string.
 * @throws {Error} On unsupported events, malformed IDs/times or missing custom header. Soft bounces/deferred/open/click
 * are deliberately not terminal/delivery evidence. Destination-server delivery never proves inbox placement or reading.
 * @remarks Discards recipient, subject, IP, links and other provider fields. The webhook's id is not assumed to be
 * a unique event ID; SHA-256 over minimal event semantics supplies the existing native replay key.
 * Uses documented ts event-occurrence seconds, not ts_epoch send time. Exact custom-header preservation and
 * retry timestamp stability are provider-review prerequisites; missing or modified correlation fails closed.
 */
export function brevoWebhookEvent(payload: unknown, now = Date.now()) {
  const event = envelope.parse(payload),
    occurredAt = new Date(event.ts * 1000).toISOString();
  if (!Number.isFinite(now) || event.ts * 1000 > now + 300000)
    throw new Error("Mail evidence unavailable.");
  const providerId = brevoProviderBinding(event["message-id"]),
    correlation = event["X-Mailin-custom"];
  const eventId = `brevo/${createHash("sha256")
    .update(JSON.stringify([event.event, providerId, occurredAt, correlation]))
    .digest("hex")}`;
  return { providerId, correlation, eventId, kind: kinds[event.event], occurredAt };
}
