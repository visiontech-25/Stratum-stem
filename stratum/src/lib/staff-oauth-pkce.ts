import "server-only";

import { createHmac } from "node:crypto";
import { RequestDenied } from "./request-security";

export type StaffOAuthCookie = Readonly<{ name: string; value: string }>;

/** Match the request-local SSR slot, not its legacy mirror or unlocked flow index.
 * Reject ambiguous base/chunk forms rather than accepting the chunker's precedence.
 * This is byte continuity only; the supported SDK still interprets the verifier.
 */
export function staffPkceCookieDigest(
  cookies: readonly StaffOAuthCookie[],
  authCookie: string,
  flowId: string,
  secret: string,
): string {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(flowId)) throw new RequestDenied(400);
  const incoming = cookies.filter(
    ({ name }) =>
      name === authCookie || name.startsWith(`${authCookie}.`) || name.startsWith(`${authCookie}-`),
  );
  if (
    incoming.length > 64 ||
    new Set(incoming.map(({ name }) => name)).size !== incoming.length ||
    incoming.reduce((size, cookie) => size + Buffer.byteLength(cookie.value, "utf8"), 0) > 32768
  )
    throw new RequestDenied(400);
  const key = `${authCookie}-flow-${flowId}-code-verifier`;
  const selected = incoming.filter(({ name }) => name === key || name.startsWith(`${key}.`));
  if (
    !selected.length ||
    selected.length > 16 ||
    selected.some(({ value }) => !value || /[^\x21-\x7e]/.test(value)) ||
    selected.reduce((size, cookie) => size + cookie.value.length, 0) > 4096
  )
    throw new RequestDenied(400);
  const base = selected.find(({ name }) => name === key);
  let ordered: StaffOAuthCookie[];
  if (base) {
    if (selected.length !== 1) throw new RequestDenied(400);
    ordered = [base];
  } else {
    ordered = [];
    for (let index = 0; index < selected.length; index += 1) {
      const chunk = selected.find(({ name }) => name === `${key}.${index}`);
      if (!chunk) throw new RequestDenied(400);
      ordered.push(chunk);
    }
  }
  return createHmac("sha256", secret)
    .update(
      `stratum-staff-selected-pkce-v1:${JSON.stringify([key, ordered.map(({ name, value }) => [name, value])])}`,
    )
    .digest("base64url");
}

/** Anonymous sign-in cannot replace an incoming Auth session, including malformed chunks. */
export function requireNoStaffAuthSessionCookies(
  cookies: readonly StaffOAuthCookie[],
  authCookie: string,
): void {
  if (cookies.some(({ name }) => name === authCookie || name.startsWith(`${authCookie}.`)))
    throw new RequestDenied(409);
}
