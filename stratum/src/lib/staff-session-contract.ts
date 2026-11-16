import { z } from "zod";
import { UUID } from "./staff-identifiers";

const id = z.string().regex(UUID);
const timestamp = z
  .string()
  .max(64)
  .refine((value) => Number.isFinite(Date.parse(value)));
const session = z
  .object({
    id,
    created_at: timestamp,
    last_seen_at: timestamp,
    absolute_expires_at: timestamp,
    revoked_at: timestamp.nullable(),
    is_current: z.boolean(),
    state: z.enum(["revoked", "expired", "unavailable", "inactive", "active"]),
  })
  .strict();

/** Reject unexpected fields instead of returning raw database/provider records. */
export const staffSessionProjection = z
  .object({
    current_session_id: id,
    sessions: z.array(session).max(50),
    more_available: z.boolean(),
  })
  .strict();

export type StaffSessionProjection = z.infer<typeof staffSessionProjection>;
export type StaffSessionCommand =
  | { kind: "list" }
  | { kind: "logout" }
  | { kind: "revoke"; sessionId: string }
  | { kind: "revoke_all" };

export function sessionOperationBinding(command: StaffSessionCommand, userId: string) {
  if (!UUID.test(userId)) throw new Error("Invalid session operation binding.");
  switch (command.kind) {
    case "list":
      return { operation: "sessions.list", target: userId, stepUp: false } as const;
    case "logout":
      return { operation: "sessions.logout", target: userId, stepUp: false } as const;
    case "revoke":
      if (!UUID.test(command.sessionId)) throw new Error("Invalid session operation binding.");
      return { operation: "sessions.revoke", target: command.sessionId, stepUp: true } as const;
    case "revoke_all":
      return { operation: "sessions.revoke_all", target: userId, stepUp: true } as const;
    default:
      throw new Error("Invalid session operation binding.");
  }
}
