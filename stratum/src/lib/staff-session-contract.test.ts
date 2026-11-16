import { describe, expect, it } from "vitest";
import {
  sessionOperationBinding,
  staffSessionProjection,
  type StaffSessionCommand,
} from "./staff-session-contract";

const userId = "00000000-0000-0000-0000-000000000001";
const sessionId = "00000000-0000-0000-0000-000000000002";
const timestamp = "2026-11-06T09:00:00Z";
const session = {
  id: sessionId,
  created_at: timestamp,
  last_seen_at: timestamp,
  absolute_expires_at: "2026-11-06T17:00:00Z",
  revoked_at: null,
  is_current: true,
  state: "active",
};
const projection = { current_session_id: sessionId, sessions: [session], more_available: false };

describe("private safe session projection and exact operations", () => {
  it("accepts only the bounded public-to-the-current-member projection", () => {
    expect(staffSessionProjection.parse(projection)).toEqual(projection);
    for (const invalid of [
      { ...projection, access_token: "synthetic-not-a-token" },
      { ...projection, sessions: [{ ...session, auth_session_id: sessionId }] },
      { ...projection, sessions: [{ ...session, handle: "opaque" }] },
      { ...projection, sessions: [{ ...session, created_at: "invalid" }] },
      { ...projection, sessions: [{ ...session, state: "owner" }] },
      { ...projection, current_session_id: "invalid" },
      { ...projection, sessions: Array.from({ length: 51 }, () => session) },
    ])
      expect(staffSessionProjection.safeParse(invalid).success).toBe(false);
  });
  it("binds list/logout to the identity, single revoke to the private target, and all revoke to identity", () => {
    expect(sessionOperationBinding({ kind: "list" }, userId)).toEqual({
      operation: "sessions.list",
      target: userId,
      stepUp: false,
    });
    expect(sessionOperationBinding({ kind: "logout" }, userId)).toEqual({
      operation: "sessions.logout",
      target: userId,
      stepUp: false,
    });
    expect(sessionOperationBinding({ kind: "revoke", sessionId }, userId)).toEqual({
      operation: "sessions.revoke",
      target: sessionId,
      stepUp: true,
    });
    expect(sessionOperationBinding({ kind: "revoke_all" }, userId)).toEqual({
      operation: "sessions.revoke_all",
      target: userId,
      stepUp: true,
    });
    expect(() =>
      sessionOperationBinding({ kind: "revoke", sessionId: "invalid" }, userId),
    ).toThrow();
    expect(() => sessionOperationBinding({ kind: "list" }, "invalid")).toThrow();
    expect(() =>
      sessionOperationBinding({ kind: "arbitrary" } as unknown as StaffSessionCommand, userId),
    ).toThrow();
  });
});
