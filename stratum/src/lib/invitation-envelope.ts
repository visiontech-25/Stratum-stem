import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
/** Generates one sealed acceptance token for a fixed intended invitation/version.
 * @param invitationId UUID from the strict server command, never an arbitrary mail recipient.
 * @param resultingVersion Native resulting positive integer version; included as authenticated associated data.
 * @param key Canonical Base64url32-byte reviewed envelope key, server-only and never logged.
 * @returns Digest and versioned AES-256-GCM envelope only; raw token is not returned or persisted in application/browser state.
 * @throws Error for unsupported inputs; no insecure encryption/key fallback.
 */
export function sealInvitationToken(invitationId: string, resultingVersion: number, key: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invitationId) ||
    !Number.isSafeInteger(resultingVersion) ||
    resultingVersion < 1 ||
    !/^[A-Za-z0-9_-]{43}$/.test(key)
  )
    throw new Error("Invalid envelope scope.");
  const keyBytes = Buffer.from(key, "base64url"),
    nonce = randomBytes(12);
  if (keyBytes.length !== 32 || keyBytes.toString("base64url") !== key) {
    keyBytes.fill(0);
    throw new Error("Invalid envelope key.");
  }
  const token = Buffer.from(randomBytes(32).toString("base64url"), "ascii");
  try {
    const cipher = createCipheriv("aes-256-gcm", keyBytes, nonce);
    cipher.setAAD(
      Buffer.from(`staff-invitation-v1:${invitationId.toLowerCase()}:${resultingVersion}`, "utf8"),
    );
    const ciphertext = Buffer.concat([cipher.update(token), cipher.final()]);
    return {
      tokenDigest: createHash("sha256").update(token).digest("hex"),
      tokenEnvelope: `v1.${nonce.toString("base64url")}.${ciphertext.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}`,
    };
  } finally {
    token.fill(0);
    keyBytes.fill(0);
  }
}

/** Opens an isolated native claim's sealed token for its exact invitation/token-version and verifies its retained digest.
 * @param invitationId Stored invitation UUID; no caller-supplied recipient is used.
 * @param tokenVersion Token generation version, which is unchanged by delivery authorization or revocation.
 * @param envelope Versioned canonical AES-GCM nonce/ciphertext/tag.
 * @param digest Retained SHA-256 of the exact ASCII bearer token.
 * @param key Canonical 32-byte Base64url envelope key.
 * @returns A short-lived token for a fixed acceptance fragment only; never return/log it to the sending browser.
 * @throws Error for any scope/tag/digest/canonical encoding failure; the consumed claim must not be retried.
 */
export function openInvitationToken(
  invitationId: string,
  tokenVersion: number,
  envelope: string,
  digest: string,
  key: string,
): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invitationId) ||
    !Number.isSafeInteger(tokenVersion) ||
    tokenVersion < 1 ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    !/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{58}\.[A-Za-z0-9_-]{22}$/.test(envelope) ||
    !/^[A-Za-z0-9_-]{43}$/.test(key)
  )
    throw new Error("Invalid invitation envelope.");
  const keyBytes = Buffer.from(key, "base64url"),
    parts = envelope
      .split(".")
      .slice(1)
      .map((part) => Buffer.from(part, "base64url"));
  let token: Buffer | undefined;
  try {
    if (
      keyBytes.length !== 32 ||
      keyBytes.toString("base64url") !== key ||
      parts.some((part, index) => part.toString("base64url") !== envelope.split(".")[index + 1])
    )
      throw new Error("Invalid invitation envelope.");
    const decipher = createDecipheriv("aes-256-gcm", keyBytes, parts[0]);
    decipher.setAAD(
      Buffer.from(`staff-invitation-v1:${invitationId.toLowerCase()}:${tokenVersion}`, "utf8"),
    );
    decipher.setAuthTag(parts[2]);
    token = Buffer.concat([decipher.update(parts[1]), decipher.final()]);
    if (
      token.length !== 43 ||
      !/^[A-Za-z0-9_-]{43}$/.test(token.toString("ascii")) ||
      !timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(digest, "hex"))
    )
      throw new Error("Invalid invitation envelope.");
    return token.toString("ascii");
  } finally {
    token?.fill(0);
    keyBytes.fill(0);
  }
}
