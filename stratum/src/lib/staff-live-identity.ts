import "server-only";

import { RequestDenied } from "./request-security";
import type { StaffAuthRequest } from "./staff-auth-request";
import { validateVerifiedIdentity } from "./staff-identity-validation";
import type { StaffAuthDispatch } from "./staff-auth-dispatch";

const verifiedTokens = new WeakMap<
  object,
  { token: string; auth: StaffAuthRequest; email: string; displayName: string }
>();

/** Presentation only, for the admitted user's own page. Editable names never determine privileges. */
export function staffDisplay(identity: VerifiedStaffIdentity) {
  requireVerifiedStaffIdentity(identity);
  const { email, displayName } = verifiedTokens.get(identity)!;
  return { email, displayName };
}
export type VerifiedStaffIdentity = ReturnType<typeof validateVerifiedIdentity>;

export async function verifyStaffIdentity(auth: StaffAuthRequest): Promise<VerifiedStaffIdentity> {
  if (auth.request.signal.aborted) throw new RequestDenied(401);
  // Reading a stored session obtains a token; it confers no trust by itself.
  const stored = await auth.client.auth.getSession();
  if (auth.request.signal.aborted) throw new RequestDenied(401);
  const token = stored.data?.session?.access_token;
  if (stored.error !== null) throw new RequestDenied(401);
  return verifyStaffTokenIdentity(auth, token);
}

/** Validate the exact token acknowledged by this request's supported Auth operation.
 * Never substitute SDK storage or trust the operation's returned user metadata.
 * This establishes identity only; membership, admission and fences remain separate.
 */
export async function verifyStaffTokenIdentity(
  auth: StaffAuthRequest,
  token: unknown,
): Promise<VerifiedStaffIdentity> {
  if (auth.request.signal.aborted || typeof token !== "string" || token.length === 0)
    throw new RequestDenied(401);
  const signed = await auth.client.auth.getClaims(token);
  if (auth.request.signal.aborted || signed.error !== null || !signed.data)
    throw new RequestDenied(401);
  const live = await auth.client.auth.getUser(token);
  if (auth.request.signal.aborted || live.error !== null || !live.data?.user)
    throw new RequestDenied(401);
  const identity = Object.freeze(
    validateVerifiedIdentity(signed.data.claims, live.data.user, auth.configuration.supabaseUrl),
  );
  const name: unknown = live.data.user.user_metadata?.full_name;
  const displayName =
    typeof name === "string" && name.length <= 100 && !/[\p{Cc}\p{Cf}]/u.test(name)
      ? name.trim()
      : "";
  verifiedTokens.set(identity, { token, auth, email: live.data.user.email!, displayName });
  return identity;
}

/** Cleanup only for a session produced by this request's supported SDK operation.
 * Never supply a token inferred from cookies, a failed identity or another session.
 * This grants no identity association or admission; local scope cannot be widened.
 */
export async function discardNewStaffSession(
  auth: StaffAuthRequest,
  token: string | undefined,
): Promise<boolean> {
  let acknowledged = false;
  try {
    if (typeof token === "string" && token.length > 0)
      acknowledged = (await auth.client.auth.admin.signOut(token, "local")).error === null;
  } catch {
    /* Rejection/lost reply is not acknowledgement; do not retry. */
  } finally {
    auth.clearAuthCookies();
  }
  // Cookie expiry is not server revocation; access JWTs may survive until expiry.
  return acknowledged;
}

export function requireVerifiedStaffIdentity(identity: VerifiedStaffIdentity, aal2 = true): void {
  const association = verifiedTokens.get(identity);
  if (
    !association ||
    association.auth.request.signal.aborted ||
    identity.expiresAt <= Date.now() ||
    (aal2 && identity.assurance !== "aal2")
  )
    throw new RequestDenied(401);
  association.auth.requireUsable();
}

/** Provider/MFA work must use the request adapter that produced this exact identity. */
export function requireStaffIdentityRequest(
  auth: StaffAuthRequest,
  identity: VerifiedStaffIdentity,
  aal2 = false,
): void {
  requireVerifiedStaffIdentity(identity, aal2);
  if (verifiedTokens.get(identity)?.auth !== auth) throw new RequestDenied(401);
}

/** Raw captured tokens stay in this server-only association, never in caller/browser fields. */
export async function runVerifiedStaffAuthOperation<Result>(
  auth: StaffAuthRequest,
  identity: VerifiedStaffIdentity,
  operation: StaffAuthDispatch,
  work: () => Promise<Result>,
): Promise<Result> {
  requireStaffIdentityRequest(auth, identity);
  return auth.guardedDispatch(
    operation,
    verifiedTokens.get(identity)!.token,
    () => requireStaffIdentityRequest(auth, identity),
    work,
  );
}

/** Uses the supported API with a USER token and publishable key, never a privileged key.
 * Unlike GoTrueClient.signOut, this method does not suppress provider 401/403/404 errors.
 * A successful response is a provider acknowledgement, not an independent revocation test.
 */
export async function requestAuthRevocation(
  auth: StaffAuthRequest,
  identity: VerifiedStaffIdentity,
  scope: "local" | "global",
) {
  requireStaffIdentityRequest(auth, identity, true);
  const result = await auth.client.auth.admin.signOut(verifiedTokens.get(identity)!.token, scope);
  return { acknowledged: result.error === null };
}

/** Sign out an unadmitted Auth identity at AAL1 or AAL2; never grants private access.
 * The HTTP caller refuses an admitted private handle and cannot request global scope.
 */
export async function requestPreAdmissionAuthRevocation(
  auth: StaffAuthRequest,
  identity: VerifiedStaffIdentity,
) {
  requireStaffIdentityRequest(auth, identity);
  const result = await auth.client.auth.admin.signOut(verifiedTokens.get(identity)!.token, "local");
  return { acknowledged: result.error === null };
}
