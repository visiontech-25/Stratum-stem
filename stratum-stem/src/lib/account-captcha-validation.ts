import { AccountRequestDenied } from "./account-request-security";

/** Pure validation of a trusted HTTPS Siteverify response, not of browser JSON. */
export function validateAccountCaptcha(
  result: unknown,
  hostname: string,
  action: string,
  cdata: string,
  now = Date.now(),
): void {
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw new AccountRequestDenied(400);
  const value = result as Record<string, unknown>;
  const required = ["success", "hostname", "action", "cdata", "challenge_ts"];
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    value.success !== true ||
    value.hostname !== hostname ||
    value.action !== action ||
    value.cdata !== cdata ||
    typeof value.challenge_ts !== "string"
  )
    throw new AccountRequestDenied(400);
  const timestamp = Date.parse(value.challenge_ts);
  if (!Number.isFinite(timestamp) || timestamp > now || now - timestamp >= 300000)
    throw new AccountRequestDenied(400);
}
