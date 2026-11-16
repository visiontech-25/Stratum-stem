import "server-only";

import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { RequestDenied } from "./request-security";
import {
  requireStaffOAuthBinding,
  staffCallbackParameters,
  staffOAuthContext,
  type StaffOAuthContext,
} from "./staff-oauth-binding";

export const STAFF_HANDOFF_LIFETIME_SECONDS = 120;
const DOMAIN = "stratum-staff-oauth-handoff-v1";
const SELECTOR = /^[A-Za-z0-9_-]{43}$/;
type Handoff = Readonly<{
  code: string;
  flowId: string;
  binding: string;
  selector: string;
  issuedAt: number;
}>;

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update(DOMAIN).digest();
}
function associated(context: StaffOAuthContext): Buffer {
  return Buffer.from(`${DOMAIN}:${staffOAuthContext(context)}`, "utf8");
}
function decode(value: string): Buffer {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) throw new RequestDenied(400);
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new RequestDenied(400);
  return bytes;
}
function validate(
  value: unknown,
  context: StaffOAuthContext,
  secret: string,
  now: number,
): Handoff {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestDenied(400);
  const fields = value as Record<string, unknown>;
  if (
    Object.keys(fields).length !== 5 ||
    !["code", "flowId", "binding", "selector", "issuedAt"].every((name) =>
      Object.hasOwn(fields, name),
    ) ||
    typeof fields.code !== "string" ||
    typeof fields.flowId !== "string" ||
    typeof fields.binding !== "string" ||
    typeof fields.selector !== "string" ||
    !SELECTOR.test(fields.selector) ||
    typeof fields.issuedAt !== "number" ||
    !Number.isSafeInteger(fields.issuedAt) ||
    fields.issuedAt < 0 ||
    !Number.isSafeInteger(now) ||
    fields.issuedAt > now ||
    now - fields.issuedAt >= STAFF_HANDOFF_LIFETIME_SECONDS * 1000
  )
    throw new RequestDenied(400);
  const url = new URL("/auth/callback", context.appOrigin);
  url.searchParams.set("code", fields.code);
  url.searchParams.set("sb_flow_id", fields.flowId);
  staffCallbackParameters(url);
  requireStaffOAuthBinding(fields.binding, fields.flowId, context, secret, now);
  return Object.freeze({
    code: fields.code,
    flowId: fields.flowId,
    binding: fields.binding,
    selector: fields.selector,
    issuedAt: fields.issuedAt,
  });
}

/** Server-only credential transport. The selector is a stale-page discriminator, not authority. */
export function sealStaffOAuthHandoff(
  parameters: Readonly<{ code: string; flowId: string; binding: string }>,
  context: StaffOAuthContext,
  secret: string,
  now = Date.now(),
): string {
  const value = validate(
    { ...parameters, selector: randomBytes(32).toString("base64url"), issuedAt: now },
    context,
    secret,
    now,
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  cipher.setAAD(associated(context));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const token = [
    "v1",
    iv.toString("base64url"),
    ciphertext.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
  ].join(".");
  if (token.length > 3800) throw new RequestDenied(400);
  return token;
}

export function openStaffOAuthHandoff(
  token: string | undefined,
  context: StaffOAuthContext,
  secret: string,
  now = Date.now(),
): Handoff {
  try {
    if (!token || token.length > 3800) throw new RequestDenied(400);
    const parts = token.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw new RequestDenied(400);
    const iv = decode(parts[1]);
    const ciphertext = decode(parts[2]);
    const tag = decode(parts[3]);
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > 2800)
      throw new RequestDenied(400);
    const decipher = createDecipheriv("aes-256-gcm", key(secret), iv);
    decipher.setAAD(associated(context));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return validate(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)),
      context,
      secret,
      now,
    );
  } catch {
    throw new RequestDenied(400);
  }
}
