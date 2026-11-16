import type { JwtPayload, User } from "@supabase/supabase-js";
import { AccountRequestDenied } from "./account-request-security";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Only call with SDK-verified claims and live getUser for exactly the same access token. */
export function validateAccountIdentity(
  claims: JwtPayload,
  user: User,
  supabaseUrl: string,
  now = Date.now(),
) {
  const seconds = now / 1000;
  const confirmation = Date.parse(user.email_confirmed_at ?? "");
  if (
    claims.iss !== `${supabaseUrl}/auth/v1` ||
    !(
      claims.aud === "authenticated" ||
      (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === "authenticated")
    ) ||
    claims.role !== "authenticated" ||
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
    !Number.isFinite(confirmation) ||
    confirmation > now ||
    typeof user.email !== "string" ||
    user.email.length < 3 ||
    user.email.length > 320 ||
    (claims.aal !== "aal1" && claims.aal !== "aal2")
  )
    throw new AccountRequestDenied(401);
  // Identity is not customer onboarding, legal acceptance, ownership of historic inquiries, or staff membership.
  return {
    userId: claims.sub,
    authSessionId: claims.session_id,
    assurance: claims.aal,
    expiresAt: claims.exp * 1000,
  } as const;
}

export type VerifiedAccountIdentity = Readonly<ReturnType<typeof validateAccountIdentity>>;
