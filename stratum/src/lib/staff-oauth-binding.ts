import { createHmac, timingSafeEqual } from "node:crypto";
import { RequestDenied } from "./request-security";

export const STAFF_OAUTH_LIFETIME_SECONDS = 600;
const FLOW_ID = /^[A-Za-z0-9_-]{8,64}$/;
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
export type StaffOAuthContext = Readonly<{ appOrigin: string; supabaseUrl: string }>;

/** Fixed anonymous Google sign-in only. This is not a linking/recovery authority. */
export function staffOAuthContext(context: StaffOAuthContext): string {
  return JSON.stringify([
    "google_sign_in",
    context.appOrigin,
    context.supabaseUrl,
    "/mfa",
    null,
    null,
  ]);
}

function mac(value: string, context: StaffOAuthContext, secret: string) {
  return createHmac("sha256", secret)
    .update(`stratum-staff-oauth-v2:${staffOAuthContext(context)}:${value}`)
    .digest("base64url");
}

export function newStaffOAuthBinding(
  flowId: string,
  pkceDigest: string,
  context: StaffOAuthContext,
  secret: string,
  now = Date.now(),
): string {
  if (!FLOW_ID.test(flowId) || !DIGEST.test(pkceDigest) || !Number.isSafeInteger(now) || now < 0)
    throw new RequestDenied();
  const value = `v2.${flowId}.${Math.floor(now / 1000)}.${pkceDigest}`;
  return `${value}.${mac(value, context, secret)}`;
}

/** Authenticate action/origins/fixed return/anonymous initiator and exact selected-cookie bytes.
 * Old flow-only cookies deliberately fail closed; no compatibility downgrade is allowed.
 */
export function requireStaffOAuthBinding(
  cookie: string | undefined,
  flowId: string,
  context: StaffOAuthContext,
  secret: string,
  now = Date.now(),
): Readonly<{ pkceDigest: string; issuedAt: number }> {
  if (!cookie || cookie.length > 192 || !FLOW_ID.test(flowId)) throw new RequestDenied();
  const parts = cookie.split(".");
  if (
    parts.length !== 5 ||
    parts[0] !== "v2" ||
    parts[1] !== flowId ||
    !/^\d{10}$/.test(parts[2]) ||
    !DIGEST.test(parts[3]) ||
    !DIGEST.test(parts[4])
  )
    throw new RequestDenied();
  const issuedAt = Number(parts[2]) * 1000;
  if (
    !Number.isSafeInteger(now) ||
    issuedAt > now ||
    now - issuedAt >= STAFF_OAUTH_LIFETIME_SECONDS * 1000
  )
    throw new RequestDenied();
  const expected = mac(parts.slice(0, 4).join("."), context, secret);
  if (!timingSafeEqual(Buffer.from(parts[4]), Buffer.from(expected))) throw new RequestDenied();
  return Object.freeze({ pkceDigest: parts[3], issuedAt });
}

export type StaffCallbackOutcome =
  { kind: "exchange"; code: string; flowId: string } | { kind: "provider-error"; flowId?: string };

/** Provider error text is untrusted protocol data, never a message, destination or authority. */
export function staffCallbackOutcome(url: URL): StaffCallbackOutcome {
  if (url.search.length > 4096 || url.hash) throw new RequestDenied(400);
  const parameters = url.searchParams;
  const failure = ["error", "error_code", "error_description"].some((key) => parameters.has(key));
  if (!failure) return { kind: "exchange", ...staffCallbackParameters(url) };

  const allowed = ["error", "error_code", "error_description", "sb_flow_id"];
  for (const [key, value] of parameters) {
    if (
      !allowed.includes(key) ||
      parameters.getAll(key).length !== 1 ||
      value.length === 0 ||
      /[\u0000-\u001f\u007f]/.test(value)
    )
      throw new RequestDenied(400);
  }
  const error = parameters.get("error") ?? "";
  const errorCode = parameters.get("error_code");
  const description = parameters.get("error_description");
  const flowId = parameters.get("sb_flow_id");
  if (
    !/^[A-Za-z0-9_-]{1,64}$/.test(error) ||
    (errorCode !== null && !/^[A-Za-z0-9_-]{1,64}$/.test(errorCode)) ||
    (description !== null && description.length > 1024) ||
    (flowId !== null && !FLOW_ID.test(flowId))
  )
    throw new RequestDenied(400);
  // An unbound failure can only deny. Never reflect or retain provider error fields.
  return flowId === null ? { kind: "provider-error" } : { kind: "provider-error", flowId };
}

export function staffCallbackParameters(url: URL) {
  if (url.search.length > 4096) throw new RequestDenied(400);
  const allowed = ["code", "sb_flow_id"];
  for (const [key] of url.searchParams) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1)
      throw new RequestDenied(400);
  }
  const code = url.searchParams.get("code") ?? "";
  const flowId = url.searchParams.get("sb_flow_id") ?? "";
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(code) || !FLOW_ID.test(flowId)) throw new RequestDenied(400);
  return { code, flowId };
}
