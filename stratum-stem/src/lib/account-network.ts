import { isIP } from "node:net";
import { AccountRequestDenied } from "./account-request-security";

/** Reviewed ingress must REMOVE caller copies, overwrite exactly one IP and block origin bypass.
 * A setting name alone does not prove that boundary. Never fall back to X-Forwarded-For. */
export function accountNetworkAddress(request: Request, header: string): string {
  const value = request.headers.get(header);
  if (!value || value.length > 45 || value !== value.trim() || !isIP(value))
    throw new AccountRequestDenied(503);
  if (isIP(value) === 4) return value;
  try {
    return new URL(`http://[${value}]/`).hostname.slice(1, -1).toLowerCase();
  } catch {
    throw new AccountRequestDenied(503);
  }
}
