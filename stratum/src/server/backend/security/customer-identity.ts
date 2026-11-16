import { createClient } from "@supabase/supabase-js";
import type { CustomerConfiguration } from "./customer-configuration.js";
import { boundedResponseBytes, CustomerDenied } from "./http.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type CustomerIdentity = Readonly<{
  userId: string;
  sessionId: string;
  email: string;
  expiresAt: number;
}>;
const requests = new WeakMap<CustomerIdentity, Request>();

/** Stateless, request-local SDK. No stored session, refresh, caller JWKS or expired-token option. */
export async function verifyCustomerIdentity(
  request: Request,
  token: string,
  configuration: CustomerConfiguration,
): Promise<CustomerIdentity> {
  const deadline = AbortSignal.any([request.signal, AbortSignal.timeout(7000)]);
  const authFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (
      url.origin !== configuration.supabaseUrl ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      !["/auth/v1/user", "/auth/v1/.well-known/jwks.json"].includes(url.pathname) ||
      (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase() !== "GET"
    )
      throw new CustomerDenied();
    const response = await fetch(input, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: deadline,
    });
    const bytes = await boundedResponseBytes(response, 65536, 3000, deadline);
    return new Response(bytes.slice(), {
      status: response.status,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const client = createClient(configuration.supabaseUrl, configuration.publishableKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        debug: false,
      },
      global: { fetch: authFetch },
    });
    const signed = await client.auth.getClaims(token);
    if (signed.error !== null || !signed.data) throw new CustomerDenied(401);
    const live = await client.auth.getUser(token);
    if (live.error !== null || !live.data?.user) throw new CustomerDenied(401);
    const claims = signed.data.claims,
      user = live.data.user,
      now = Date.now(),
      seconds = now / 1000;
    const confirmed = Date.parse(user.email_confirmed_at ?? "");
    if (
      deadline.aborted ||
      claims.iss !== `${configuration.supabaseUrl}/auth/v1` ||
      !(
        claims.aud === "authenticated" ||
        (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === "authenticated")
      ) ||
      claims.role !== "authenticated" ||
      !uuid.test(claims.sub) ||
      claims.sub !== user.id ||
      typeof claims.session_id !== "string" ||
      !uuid.test(claims.session_id) ||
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
      user.email.length < 3 ||
      user.email.length > 320 ||
      user.email.trim() !== user.email ||
      /[\u0000- \u007f]/.test(user.email) ||
      (claims.aal !== "aal1" && claims.aal !== "aal2")
    )
      throw new CustomerDenied(401);
    const identity = Object.freeze({
      userId: claims.sub,
      sessionId: claims.session_id,
      email: user.email,
      expiresAt: claims.exp * 1000,
    });
    requests.set(identity, request);
    return identity;
  } catch (error) {
    if (error instanceof CustomerDenied) throw error;
    throw new CustomerDenied();
  }
}
export function requireCustomerIdentity(request: Request, identity: CustomerIdentity): void {
  if (
    requests.get(identity) !== request ||
    request.signal.aborted ||
    identity.expiresAt <= Date.now()
  )
    throw new CustomerDenied(401);
}
