import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { iotConnection, type IotConnection } from "./iot-contract";

function scope(id: string, version: number, secret: string) {
  if (
    !/^[a-f0-9-]{36}$/.test(id) ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > 2147483645 ||
    !/^[A-Za-z0-9_-]{43}$/.test(secret)
  )
    throw new Error("IoT envelope unavailable.");
  const key = Buffer.from(secret, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== secret)
    throw new Error("IoT envelope unavailable.");
  return { key, aad: Buffer.from(`iot-connection-v1:${id}:${version}`, "utf8") };
}
/** Seal validated credentials with AES-256-GCM, bound to the project UUID and configuration version.
 * @param connection Validated private broker settings; never logged or returned to the browser.
 * @param id Existing portfolio UUID.
 * @param version Resulting positive configuration version.
 * @param secret Server-only canonical base64url 32-byte key.
 * @returns Versioned authenticated envelope; throws for invalid inputs or encryption failure.
 */
export function sealIotConnection(
  connection: IotConnection,
  id: string,
  version: number,
  secret: string,
): string {
  const { key, aad } = scope(id, version, secret),
    nonce = randomBytes(12);
  const plain = Buffer.from(JSON.stringify(iotConnection.parse(connection)), "utf8");
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad);
    const bytes = Buffer.concat([cipher.update(plain), cipher.final()]);
    return `v1.${nonce.toString("base64url")}.${bytes.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}`;
  } finally {
    plain.fill(0);
    key.fill(0);
  }
}
/** Open an envelope only for its original project/configuration version.
 * @param envelope Stored authenticated ciphertext (maximum 4,200 characters).
 * @param id Stored portfolio UUID; moving ciphertext to another project fails authentication.
 * @param version Original credential version, preserved by verify/disable operations.
 * @param secret Server-only canonical base64url 32-byte key.
 * @returns Short-lived validated credentials; throws on tampering, incorrect key or malformed plaintext.
 */
export function openIotConnection(
  envelope: string,
  id: string,
  version: number,
  secret: string,
): IotConnection {
  const { key, aad } = scope(id, version, secret);
  let plain: Buffer | undefined;
  try {
    if (!/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{22}$/.test(envelope))
      throw new Error("IoT envelope unavailable.");
    const encoded = envelope.split(".").slice(1),
      parts = encoded.map((value) => Buffer.from(value, "base64url"));
    if (parts.some((value, index) => value.toString("base64url") !== encoded[index]))
      throw new Error("IoT envelope unavailable.");
    const decipher = createDecipheriv("aes-256-gcm", key, parts[0]);
    decipher.setAAD(aad);
    decipher.setAuthTag(parts[2]);
    plain = Buffer.concat([decipher.update(parts[1]), decipher.final()]);
    return iotConnection.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)));
  } finally {
    plain?.fill(0);
    key.fill(0);
  }
}
