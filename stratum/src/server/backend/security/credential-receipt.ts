import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { credentialOperation, type CredentialClaim } from "../contracts/credentials.js";
import type { CredentialConfiguration } from "./credential-configuration.js";
import type { CredentialIdentity } from "./credential-identity.js";
import { CredentialDenied } from "./credential-http.js";

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const permit = z.strictObject({
  version: z.literal(1),
  userId: uuid,
  sessionId: uuid,
  requestId: uuid,
  claimId: uuid,
  operation: credentialOperation,
  expiresAt: z.number().int().safe().positive(),
  until: z.number().int().safe().positive(),
});
export type CredentialReceiptBinding = Readonly<z.infer<typeof permit>>;
const requests = new WeakMap<CredentialReceiptBinding, Request>();
const mac = (configuration: CredentialConfiguration, payload: string) =>
  createHmac("sha256", configuration.receiptSecret)
    .update(
      `stratum-credential-evidence-v1\n${configuration.origin}\n${configuration.appOrigin}\n${payload}`,
    )
    .digest("base64url");

/** Internal caller must invoke only AFTER acknowledged claim COMMIT. Never publish to browsers.
 * The HMAC permits only the exact evidence transition until captured expiry or 120 seconds.
 */
export function issueCredentialReceipt(
  configuration: CredentialConfiguration,
  identity: CredentialIdentity,
  claim: CredentialClaim,
): string {
  const value = permit.parse({
    version: 1,
    userId: identity.userId,
    sessionId: identity.sessionId,
    requestId: claim.requestId,
    claimId: claim.claimId,
    operation: claim.operation,
    expiresAt: identity.expiresAt,
    until: Math.min(identity.expiresAt, Date.now() + 120000),
  });
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${payload}.${mac(configuration, payload)}`;
}
/** Evidence-only authorization, independent of live Auth after denial/provider work.
 * Validates signature, time and exact command binding. SQL rechecks persisted claim/expiry.
 * @throws CredentialDenied for malformed, expired or mismatched permits; never grants dispatch.
 */
export function verifyCredentialReceipt(
  request: Request,
  configuration: CredentialConfiguration,
  token: string,
  command: { requestId: string; claimId: string; operation: string },
): CredentialReceiptBinding {
  try {
    if (
      request.signal.aborted ||
      token.length > 2048 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)
    )
      throw new Error();
    const [payload, signature] = token.split(".");
    const expected = mac(configuration, payload!);
    if (!timingSafeEqual(Buffer.from(signature!), Buffer.from(expected))) throw new Error();
    const bytes = Buffer.from(payload!, "base64url");
    if (bytes.length > 1024 || bytes.toString("base64url") !== payload) throw new Error();
    const value = Object.freeze(
      permit.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))),
    );
    if (
      value.requestId !== command.requestId ||
      value.claimId !== command.claimId ||
      value.operation !== command.operation ||
      value.expiresAt <= Date.now() ||
      value.until <= Date.now() ||
      value.until > value.expiresAt ||
      value.until > Date.now() + 120000
    )
      throw new Error();
    requests.set(value, request);
    return value;
  } catch {
    throw new CredentialDenied(401);
  }
}
/** Rechecks only evidence capability freshness and exact request; no general identity permission. */
export function requireCredentialReceipt(
  request: Request,
  binding: CredentialReceiptBinding,
): void {
  if (
    requests.get(binding) !== request ||
    request.signal.aborted ||
    Math.min(binding.expiresAt, binding.until) <= Date.now()
  )
    throw new CredentialDenied(401);
}
