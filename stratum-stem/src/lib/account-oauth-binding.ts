import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { AccountRequestDenied } from "./account-request-security";

const FLOW_ID = /^[A-Za-z0-9_-]{8,64}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;
type Purpose = "google" | "signup";

/** Produces an opaque recipient binding, not an email-based identity or membership lookup.
 * @param email Intended recovery delivery address; normalized only for action consistency.
 * @returns A keyed digest kept solely in the server-owned recovery cookie.
 */
export function accountRecoveryRecipientDigest(email: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`stratum-account-recovery-recipient-v1:${email.trim().toLowerCase()}`)
    .digest("hex");
}

/** Signs one recovery action for a fixed origin and local return, never a login session.
 * The selected SDK PKCE verifier remains in its existing HttpOnly namespace.
 * @returns A cookie and redirect nonce valid for at most ten minutes.
 */
export function newAccountRecoveryBinding(
  email: string,
  secret: string,
  appOrigin: string,
  now = Date.now(),
) {
  const nonce = randomBytes(32).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      action: "recovery",
      returnPath: "/reset-password",
      appOrigin,
      nonce,
      recipientDigest: accountRecoveryRecipientDigest(email, secret),
      issuedAt: now,
      expiresAt: now + 600_000,
    }),
  ).toString("base64url");
  const cookie = `${payload}.${createHmac("sha256", secret).update(`stratum-account-recovery-action-v1:${payload}`).digest("base64url")}`;
  requireAccountRecoveryBinding(cookie, nonce, secret, appOrigin, now);
  return { cookie, nonce };
}

/** Requires the server-owned recovery action and exact redirect nonce before staging or exchange.
 * @returns Only the opaque recipient digest and fixed action expiry; neither grants identity.
 * @throws AccountRequestDenied for malformed, expired, changed-origin or changed-purpose cookies.
 */
export function requireAccountRecoveryBinding(
  cookie: string | undefined,
  nonce: string,
  secret: string,
  appOrigin: string,
  now = Date.now(),
) {
  try {
    if (
      !cookie ||
      cookie.length > 2048 ||
      !NONCE.test(nonce) ||
      !Number.isSafeInteger(now) ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cookie)
    )
      throw new Error();
    const [payload, signature] = cookie.split(".");
    const expected = createHmac("sha256", secret)
      .update(`stratum-account-recovery-action-v1:${payload}`)
      .digest("base64url");
    if (!timingSafeEqual(Buffer.from(signature!), Buffer.from(expected))) throw new Error();
    const bytes = Buffer.from(payload!, "base64url");
    if (bytes.length > 1024 || bytes.toString("base64url") !== payload) throw new Error();
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    const record = value as Record<string, unknown>;
    const fields = [
      "version",
      "action",
      "returnPath",
      "appOrigin",
      "nonce",
      "recipientDigest",
      "issuedAt",
      "expiresAt",
    ];
    if (
      Object.keys(record).length !== fields.length ||
      fields.some((field) => !Object.hasOwn(record, field)) ||
      record.version !== 1 ||
      record.action !== "recovery" ||
      record.returnPath !== "/reset-password" ||
      record.appOrigin !== appOrigin ||
      record.nonce !== nonce ||
      typeof record.recipientDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.recipientDigest) ||
      typeof record.issuedAt !== "number" ||
      !Number.isSafeInteger(record.issuedAt) ||
      record.issuedAt < 0 ||
      record.issuedAt > now ||
      typeof record.expiresAt !== "number" ||
      record.expiresAt !== record.issuedAt + 600_000 ||
      record.expiresAt <= now
    )
      throw new Error();
    return Object.freeze({ recipientDigest: record.recipientDigest, expiresAt: record.expiresAt });
  } catch {
    throw new AccountRequestDenied(401);
  }
}

function mac(value: string, secret: string) {
  return createHmac("sha256", secret)
    .update(`stratum-account-pkce-v1:${value}`)
    .digest("base64url");
}

export function newAccountBinding(
  purpose: Purpose,
  secret: string,
  flowId = "-",
  now = Date.now(),
  nonce = randomBytes(32).toString("base64url"),
) {
  if (
    !NONCE.test(nonce) ||
    (purpose === "google" && !FLOW_ID.test(flowId)) ||
    (purpose === "signup" && flowId !== "-")
  )
    throw new AccountRequestDenied();
  const value = `${purpose}.${nonce}.${flowId}.${Math.floor(now / 1000)}`;
  return { nonce, cookie: `${value}.${mac(value, secret)}` };
}

/** Signup uses supported appended sb_flow_id plus an independent browser-bound redirect nonce.
 * It never reads undocumented SDK verifier keys or falls back to the latest flow. */
export function requireAccountBinding(
  cookie: string | undefined,
  nonce: string,
  flowId: string,
  secret: string,
  now = Date.now(),
): Purpose {
  if (!cookie || cookie.length > 240 || !NONCE.test(nonce) || !FLOW_ID.test(flowId))
    throw new AccountRequestDenied();
  const [purpose, boundNonce, boundFlow, issued, signature, extra] = cookie.split(".");
  if (
    extra !== undefined ||
    (purpose !== "google" && purpose !== "signup") ||
    boundNonce !== nonce ||
    (purpose === "google" ? boundFlow !== flowId : boundFlow !== "-") ||
    !/^\d{10}$/.test(issued ?? "") ||
    !NONCE.test(signature ?? "")
  )
    throw new AccountRequestDenied();
  const value = `${purpose}.${boundNonce}.${boundFlow}.${issued}`;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(mac(value, secret))))
    throw new AccountRequestDenied();
  const issuedAt = Number(issued) * 1000;
  if (issuedAt > now || now - issuedAt >= 600_000) throw new AccountRequestDenied();
  return purpose;
}

type AccountPasswordSubject = Readonly<{
  userId: string;
  sessionId: string;
  expiresAt: number;
  tokenDigest: string;
}>;

/** Issues a password-action binding after acknowledged reauthentication/evidence recording.
 * This is not a session cookie: it binds one fixed operation, origin, exact token and identity.
 * @returns An HttpOnly cookie value plus a non-authorizing browser nonce and expiry in milliseconds.
 * @throws AccountRequestDenied if the subject is invalid or already expired.
 */
export function newAccountPasswordBinding(
  subject: AccountPasswordSubject,
  secret: string,
  appOrigin: string,
  now = Date.now(),
) {
  const nonce = randomBytes(32).toString("base64url");
  const expiresAt = Math.min(subject.expiresAt, now + 600_000);
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      action: "password",
      returnPath: "/account",
      appOrigin,
      userId: subject.userId,
      sessionId: subject.sessionId,
      tokenDigest: subject.tokenDigest,
      identityExpiry: subject.expiresAt,
      issuedAt: now,
      expiresAt,
      nonce,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(`stratum-account-password-action-v1:${payload}`)
    .digest("base64url");
  const cookie = `${payload}.${signature}`;
  requireAccountPasswordBinding(cookie, nonce, subject, secret, appOrigin, now);
  return { cookie, nonce, expiresAt };
}

/** Requires the exact action cookie and browser nonce for the reauthenticated token/UUID/session.
 * Cookie presence, UUID knowledge or a refreshed/substituted token cannot authorize this action.
 * Caller must consume the nonce once in shared storage before SQL claim; this does not grant admission.
 * @throws AccountRequestDenied for malformed, expired, cross-origin or changed identity bindings.
 */
export function requireAccountPasswordBinding(
  cookie: string | undefined,
  nonce: string,
  subject: AccountPasswordSubject,
  secret: string,
  appOrigin: string,
  now = Date.now(),
): void {
  try {
    if (
      !cookie ||
      cookie.length > 2048 ||
      !NONCE.test(nonce) ||
      !Number.isSafeInteger(now) ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(cookie)
    )
      throw new Error();
    const [payload, signature] = cookie.split(".");
    const expected = createHmac("sha256", secret)
      .update(`stratum-account-password-action-v1:${payload}`)
      .digest("base64url");
    if (!timingSafeEqual(Buffer.from(signature!), Buffer.from(expected))) throw new Error();
    const bytes = Buffer.from(payload!, "base64url");
    if (bytes.length > 1024 || bytes.toString("base64url") !== payload) throw new Error();
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    const record = value as Record<string, unknown>;
    const fields = [
      "version",
      "action",
      "returnPath",
      "appOrigin",
      "userId",
      "sessionId",
      "tokenDigest",
      "identityExpiry",
      "issuedAt",
      "expiresAt",
      "nonce",
    ];
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (
      Object.keys(record).length !== fields.length ||
      fields.some((field) => !Object.hasOwn(record, field)) ||
      record.version !== 1 ||
      record.action !== "password" ||
      record.returnPath !== "/account" ||
      record.appOrigin !== appOrigin ||
      record.nonce !== nonce ||
      !uuid.test(subject.userId) ||
      !uuid.test(subject.sessionId) ||
      !/^[a-f0-9]{64}$/.test(subject.tokenDigest) ||
      record.userId !== subject.userId ||
      record.sessionId !== subject.sessionId ||
      record.tokenDigest !== subject.tokenDigest ||
      record.identityExpiry !== subject.expiresAt ||
      !Number.isSafeInteger(subject.expiresAt) ||
      subject.expiresAt <= now ||
      typeof record.issuedAt !== "number" ||
      !Number.isSafeInteger(record.issuedAt) ||
      record.issuedAt < 0 ||
      record.issuedAt > now ||
      typeof record.expiresAt !== "number" ||
      !Number.isSafeInteger(record.expiresAt) ||
      record.expiresAt <= now ||
      record.expiresAt !== Math.min(subject.expiresAt, record.issuedAt + 600_000)
    )
      throw new Error();
  } catch {
    throw new AccountRequestDenied(401);
  }
}

export type AccountCallbackOutcome =
  | { kind: "stage"; code: string; flowId: string; binding: string }
  | { kind: "provider-error"; bound?: { flowId: string; binding: string } };

/** Error-only callbacks can deny, never stage an exchange or supply cleanup authority. */
export function accountCallbackOutcome(url: URL): AccountCallbackOutcome {
  if (url.hash || url.search.length > 4096) throw new AccountRequestDenied(400);
  const parameters = url.searchParams;
  if (!["error", "error_code", "error_description"].some((key) => parameters.has(key)))
    return { kind: "stage", ...accountCallbackParameters(url) };
  const allowed = ["error", "error_code", "error_description", "sb_flow_id", "binding"];
  for (const [key, value] of parameters) {
    if (
      !allowed.includes(key) ||
      parameters.getAll(key).length !== 1 ||
      value.length === 0 ||
      /[\u0000-\u001f\u007f]/.test(value)
    )
      throw new AccountRequestDenied(400);
  }
  const error = parameters.get("error") ?? "";
  const errorCode = parameters.get("error_code");
  const description = parameters.get("error_description");
  const flowId = parameters.get("sb_flow_id");
  const binding = parameters.get("binding");
  if (
    !/^[A-Za-z0-9_-]{1,64}$/.test(error) ||
    (errorCode !== null && !/^[A-Za-z0-9_-]{1,64}$/.test(errorCode)) ||
    (description !== null && description.length > 1024) ||
    (flowId === null) !== (binding === null) ||
    (flowId !== null && !FLOW_ID.test(flowId)) ||
    (binding !== null && !NONCE.test(binding))
  )
    throw new AccountRequestDenied(400);
  // Omit provider text entirely; partial binding data is never adopted or inferred.
  return flowId !== null && binding !== null
    ? { kind: "provider-error", bound: { flowId, binding } }
    : { kind: "provider-error" };
}

export function accountCallbackParameters(url: URL) {
  if (url.hash || url.search.length > 4096) throw new AccountRequestDenied(400);
  for (const [key] of url.searchParams) {
    if (
      !["code", "sb_flow_id", "binding"].includes(key) ||
      url.searchParams.getAll(key).length !== 1
    )
      throw new AccountRequestDenied(400);
  }
  const code = url.searchParams.get("code") ?? "";
  const flowId = url.searchParams.get("sb_flow_id") ?? "";
  const binding = url.searchParams.get("binding") ?? "";
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(code) || !FLOW_ID.test(flowId) || !NONCE.test(binding))
    throw new AccountRequestDenied(400);
  return { code, flowId, binding };
}

export function requireAccountGoogleUrl(
  value: string,
  supabaseUrl: string,
  callback: string,
): string {
  if (value.length > 8192) throw new AccountRequestDenied();
  try {
    const url = new URL(value);
    if (
      url.origin !== supabaseUrl ||
      url.pathname !== "/auth/v1/authorize" ||
      url.username ||
      url.password ||
      url.hash ||
      url.searchParams.getAll("provider").length !== 1 ||
      url.searchParams.get("provider") !== "google" ||
      url.searchParams.getAll("redirect_to").length !== 1 ||
      url.searchParams.get("redirect_to") !== callback ||
      url.searchParams.getAll("code_challenge").length !== 1 ||
      !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("code_challenge") ?? "") ||
      url.searchParams.getAll("code_challenge_method").length !== 1 ||
      url.searchParams.get("code_challenge_method") !== "s256"
    )
      throw new AccountRequestDenied();
    return url.href;
  } catch {
    throw new AccountRequestDenied();
  }
}
