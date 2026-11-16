import { AccountResponseInvalid } from "./account-response-contract";

// Browser-safe, identity-only protocol. Never expose the server's internal identity object.
export const ACCOUNT_SESSION_ENDPOINT = "/api/account/session";
export type AccountSessionSnapshot = Readonly<{
  state: "session_checked";
  assurance: "aal1" | "aal2";
  expiresAt: number;
}>;
export type AccountSessionReply = AccountSessionSnapshot | { state: "denied" | "unavailable" };

export function validateAccountSessionReply(
  status: number,
  body: unknown,
  now = Date.now(),
): AccountSessionReply {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new AccountResponseInvalid();
  const value = body as Record<string, unknown>;
  const fields = Object.keys(value);
  if (
    status === 200 &&
    fields.length === 3 &&
    fields.includes("state") &&
    fields.includes("assurance") &&
    fields.includes("expiresAt") &&
    value.state === "session_checked" &&
    (value.assurance === "aal1" || value.assurance === "aal2") &&
    typeof value.expiresAt === "number" &&
    Number.isSafeInteger(value.expiresAt) &&
    value.expiresAt > now &&
    value.expiresAt <= 8.64e15
  ) {
    return Object.freeze({
      state: "session_checked",
      assurance: value.assurance,
      expiresAt: value.expiresAt,
    });
  }
  if (
    ((status >= 400 && status <= 499) || status === 503) &&
    fields.length === 1 &&
    fields[0] === "error" &&
    value.error ===
      (status === 503
        ? "Account access is unavailable."
        : "This account request could not be accepted.")
  ) {
    return { state: status === 503 ? "unavailable" : "denied" };
  }
  throw new AccountResponseInvalid();
}
