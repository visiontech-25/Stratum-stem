import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { accountCallbackParameters } from "./account-oauth-binding";
import { AccountRequestDenied } from "./account-request-security";

type Parameters = ReturnType<typeof accountCallbackParameters>;
const LIFETIME = 120_000;
const DOMAIN = "stratum-account-callback-handoff-v1";

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update(DOMAIN).digest();
}

function validate(parameters: Parameters): Parameters {
  const url = new URL("https://callback.invalid/auth/callback");
  url.searchParams.set("code", parameters.code);
  url.searchParams.set("sb_flow_id", parameters.flowId);
  url.searchParams.set("binding", parameters.binding);
  return accountCallbackParameters(url);
}

/** Server crypto only; never import from a client component. GET stages, but does not exchange, an Auth code. */
export function sealAccountHandoff(
  parameters: Parameters,
  secret: string,
  appOrigin: string,
  now = Date.now(),
): string {
  const checked = validate(parameters);
  if (!Number.isSafeInteger(now) || now < 0) throw new AccountRequestDenied(400);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  cipher.setAAD(Buffer.from(`${DOMAIN}:${appOrigin}`));
  const plaintext = JSON.stringify({ ...checked, issuedAt: now });
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const token = [
    "v1",
    iv.toString("base64url"),
    ciphertext.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
  ].join(".");
  if (token.length > 3600) throw new AccountRequestDenied(400);
  return token;
}

export function openAccountHandoff(
  token: string | undefined,
  secret: string,
  appOrigin: string,
  now = Date.now(),
): Parameters {
  try {
    if (!token || token.length > 3600 || !Number.isSafeInteger(now))
      throw new AccountRequestDenied(400);
    const parts = token.split(".");
    if (
      parts.length !== 4 ||
      parts[0] !== "v1" ||
      !/^[A-Za-z0-9_-]{16}$/.test(parts[1]) ||
      !/^[A-Za-z0-9_-]{1,3500}$/.test(parts[2]) ||
      !/^[A-Za-z0-9_-]{22}$/.test(parts[3])
    )
      throw new AccountRequestDenied(400);
    const encoded = parts.slice(1);
    const decoded = encoded.map((part) => Buffer.from(part, "base64url"));
    if (decoded.some((part, index) => part.toString("base64url") !== encoded[index]))
      throw new AccountRequestDenied(400);
    const decipher = createDecipheriv("aes-256-gcm", key(secret), decoded[0]);
    decipher.setAAD(Buffer.from(`${DOMAIN}:${appOrigin}`));
    decipher.setAuthTag(decoded[2]);
    const plaintext = Buffer.concat([decipher.update(decoded[1]), decipher.final()]);
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new AccountRequestDenied(400);
    const record = value as Record<string, unknown>;
    const fields = ["code", "flowId", "binding", "issuedAt"];
    if (
      Object.keys(record).length !== fields.length ||
      fields.some((field) => !Object.hasOwn(record, field)) ||
      typeof record.code !== "string" ||
      typeof record.flowId !== "string" ||
      typeof record.binding !== "string" ||
      typeof record.issuedAt !== "number" ||
      !Number.isSafeInteger(record.issuedAt) ||
      record.issuedAt < 0 ||
      record.issuedAt > now ||
      now - record.issuedAt >= LIFETIME
    )
      throw new AccountRequestDenied(400);
    return validate({ code: record.code, flowId: record.flowId, binding: record.binding });
  } catch {
    throw new AccountRequestDenied(400);
  }
}
