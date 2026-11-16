import type { JwtPayload, User } from "@supabase/supabase-js";
import { RequestDenied } from "./request-security";
import { UUID } from "./staff-identifiers";

export { UUID } from "./staff-identifiers";

/** Called ONLY after SDK signature verification and live getUser for the same token. */
export function validateVerifiedIdentity(
  claims: JwtPayload,
  user: User,
  supabaseUrl: string,
  now = Date.now(),
) {
  const seconds = now / 1000;
  const confirmed = Date.parse(user.email_confirmed_at ?? "");
  if (
    claims.iss !== `${supabaseUrl}/auth/v1` ||
    !(
      claims.aud === "authenticated" ||
      (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === "authenticated")
    ) ||
    claims.role !== "authenticated" ||
    typeof claims.sub !== "string" ||
    !UUID.test(claims.sub) ||
    claims.sub !== user.id ||
    typeof claims.session_id !== "string" ||
    !UUID.test(claims.session_id) ||
    user.is_anonymous === true ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= seconds ||
    !Number.isFinite(claims.iat) ||
    claims.iat > seconds ||
    claims.iat >= claims.exp ||
    (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > seconds)) ||
    !Number.isFinite(confirmed) ||
    confirmed > now ||
    typeof user.email !== "string" ||
    !user.email ||
    user.email.length > 320 ||
    (claims.aal !== "aal1" && claims.aal !== "aal2")
  )
    throw new RequestDenied(401);
  // JWT iat is NOT original Auth-session issuance. The fixed SQL boundary checks that separately.
  return {
    userId: claims.sub,
    authSessionId: claims.session_id,
    assurance: claims.aal,
    expiresAt: claims.exp * 1000,
  } as const;
}
