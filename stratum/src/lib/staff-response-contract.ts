import { z } from "zod";
import { staffSessionProjection } from "./staff-session-contract";
import { staffFactorProjection } from "./staff-factor-contract";

/** Browser-safe fixed request/response contracts; no Auth or server configuration imports. */
export const staffEndpoints = {
  password: "/auth/password",
  google: "/auth/google",
  complete: "/auth/complete",
  admit: "/auth/admit",
  factors: "/auth/factors",
  cancel: "/auth/cancel",
  list: "/api/staff/sessions",
  logout: "/api/staff/sessions",
  revoke: "/api/staff/sessions",
  revoke_all: "/api/staff/sessions",
} as const;
export type StaffClientCommand = keyof typeof staffEndpoints;

/** Evidence about one guarded MFA fetch, never provider settlement or SQL rollback. */
const mfaFailure = z
  .object({
    ok: z.literal(false),
    state: z.literal("mfa_unconfirmed"),
    command: z.enum(["factors", "admit", "revoke", "revoke_all"]),
    operation: z.enum(["factors", "challenge", "verify"]),
    dispatch: z.enum(["not_dispatched", "attempted"]),
    protectedMutation: z.literal("not_attempted"),
    authCookiePublication: z.literal("suppressed"),
  })
  .strict()
  .refine((receipt) => receipt.command !== "factors" || receipt.operation === "factors");
export type StaffMfaFailure = z.infer<typeof mfaFailure>;

/** A receipt for another command or with extra fields conveys no accepted evidence. */
export function parseStaffMfaFailure(
  command: StaffClientCommand,
  value: unknown,
): StaffMfaFailure | null {
  const parsed = mfaFailure.safeParse(value);
  return parsed.success && parsed.data.command === command ? parsed.data : null;
}

export function staffMfaFailureMessage(receipt: StaffMfaFailure): string {
  const dispatch =
    receipt.dispatch === "attempted"
      ? "The guarded MFA request was attempted; its provider outcome is unknown."
      : "This guarded MFA request was not dispatched; earlier requests may have occurred.";
  return `${dispatch} No private admission, step-up persistence or session-revocation mutation was attempted by this submission. Staged Auth cookies were not published; this is not provider rollback or sign-out. This form is disabled. Do not repeat the submission; use the sign-in and session navigation to check current state.`;
}

const noncurrentMessage =
  "The selected private session is revoked. No provider-session revocation is claimed.";
const acknowledgedMessage = "Private revocation committed and Auth acknowledged revocation.";
const partialMessage =
  "Private revocation committed. Auth revocation was not acknowledged; retry Auth sign-out on the MFA screen.";

const acknowledged = z
  .object({
    ok: z.literal(true),
    privateRevoked: z.literal(true),
    providerAcknowledged: z.literal(true),
    next: z.literal("/login"),
    message: z.literal(acknowledgedMessage),
  })
  .strict();
const partial = z
  .object({
    ok: z.literal(true),
    privateRevoked: z.literal(true),
    providerAcknowledged: z.literal(false),
    next: z.literal("/mfa"),
    message: z.literal(partialMessage),
  })
  .strict();
const noncurrent = z
  .object({
    ok: z.literal(true),
    privateRevoked: z.literal(true),
    providerAcknowledged: z.null(),
    message: z.literal(noncurrentMessage),
  })
  .strict();
const currentRevocation = z.union([acknowledged, partial]);

function supportedProviderDestination(value: string): boolean {
  try {
    const url = new URL(value);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    return (
      (url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
      url.pathname === "/auth/v1/authorize" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.searchParams.getAll("provider").length === 1 &&
      url.searchParams.get("provider") === "google"
    );
  } catch {
    return false;
  }
}

const schemas = {
  password: z.object({ ok: z.literal(true), next: z.literal("/mfa") }).strict(),
  complete: z.object({ ok: z.literal(true), next: z.literal("/mfa") }).strict(),
  google: z
    .object({
      ok: z.literal(true),
      providerUrl: z.string().max(4096).refine(supportedProviderDestination),
    })
    .strict(),
  admit: z.object({ ok: z.literal(true), next: z.literal("/") }).strict(),
  factors: staffFactorProjection.extend({ ok: z.literal(true) }).strict(),
  cancel: z
    .object({
      ok: z.literal(true),
      next: z.literal("/login"),
      providerAcknowledged: z.literal(true),
    })
    .strict(),
  list: z.object({ ok: z.literal(true), projection: staffSessionProjection }).strict(),
  logout: currentRevocation,
  revoke: z.union([acknowledged, partial, noncurrent]),
  revoke_all: currentRevocation,
} as const;

export type StaffSuccessResponseFor<Command extends StaffClientCommand> = z.infer<
  (typeof schemas)[Command]
>;
export type StaffSuccessResponse = StaffSuccessResponseFor<StaffClientCommand>;

/** Bind success to the submitted command, not merely HTTP 200 or an `ok` flag. */
export function parseStaffSuccess<Command extends StaffClientCommand>(
  command: Command,
  value: unknown,
): StaffSuccessResponseFor<Command> {
  if (!Object.prototype.hasOwnProperty.call(schemas, command))
    throw new Error("Invalid response command.");
  // The selected schema validates the exact command; retain that relationship for callers.
  return schemas[command].parse(value) as StaffSuccessResponseFor<Command>;
}

export function staffSuccessMessage(
  command: StaffClientCommand,
  result: StaffSuccessResponse,
): string {
  if ("message" in result) return result.message;
  switch (command) {
    case "password":
      return "Sign-in response accepted. Continue to MFA; staff access is not yet admitted.";
    case "google":
      return "Google sign-in destination accepted. Sign-in is not yet complete.";
    case "complete":
      return "Sign-in completion response accepted. Continue to MFA; no private membership or admission is granted by this response.";
    case "admit":
      return "Private admission response accepted. Each protected operation checks current access.";
    case "cancel":
      return "Auth acknowledged local sign-out before private admission.";
    case "factors":
      return "Verified authenticator choices loaded. Selection does not grant private access.";
    case "list":
      return "Authorized session projection accepted. Refresh to check current state.";
    default:
      throw new Error("Missing revocation outcome.");
  }
}
