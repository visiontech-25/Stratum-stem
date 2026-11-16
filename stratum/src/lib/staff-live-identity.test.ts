import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtPayload, User } from "@supabase/supabase-js";
import type { StaffAuthRequest } from "./staff-auth-request";
import { RequestDenied } from "./request-security";
import {
  discardNewStaffSession,
  requestAuthRevocation,
  requestPreAdmissionAuthRevocation,
  requireVerifiedStaffIdentity,
  verifyStaffIdentity,
  verifyStaffTokenIdentity,
  type VerifiedStaffIdentity,
} from "./staff-live-identity";

vi.mock("server-only", () => ({}));

const now = 1_900_000_000_000;
const userId = "10000000-0000-4000-8000-000000000001";
const sessionId = "20000000-0000-4000-8000-000000000002";
const token = "synthetic-user-access-token";
const supabaseUrl = "https://project.supabase.co";

function fixture(assurance: "aal1" | "aal2" = "aal2", accessToken = token) {
  const events: string[] = [];
  const claims: JwtPayload = {
    iss: `${supabaseUrl}/auth/v1`,
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    aal: assurance,
    session_id: sessionId,
    iat: now / 1000 - 60,
    exp: now / 1000 + 300,
  };
  const user: User = {
    id: userId,
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date(now - 120_000).toISOString(),
    email: "synthetic@example.invalid",
    email_confirmed_at: new Date(now - 60_000).toISOString(),
    is_anonymous: false,
  };
  // Only consumed SDK seams are mocked; no SDK client, environment or network is loaded.
  const stored = {
    data: {
      session: { access_token: accessToken, user: { id: "untrusted-cookie-user" } } as {
        access_token: string;
        user: { id: string };
      } | null,
    },
    error: null as Error | null,
  };
  const signed = { data: { claims } as { claims: JwtPayload } | null, error: null as Error | null };
  const live = { data: { user: user as User | null }, error: null as Error | null };
  const revocation = { error: null as Error | null };
  const getSession = vi.fn(async () => {
    events.push("session");
    return stored;
  });
  const getClaims = vi.fn<(accessToken: string) => Promise<typeof signed>>(async () => {
    events.push("claims");
    return signed;
  });
  const getUser = vi.fn<(accessToken: string) => Promise<typeof live>>(async () => {
    events.push("user");
    return live;
  });
  const signOut = vi.fn<
    (accessToken: string, scope: "local" | "global") => Promise<typeof revocation>
  >(async () => {
    events.push("signOut");
    return revocation;
  });
  const clearAuthCookies = vi.fn(() => {
    events.push("clear");
  });
  const auth = {
    request: new Request("https://staff.example.invalid/auth/admit"),
    requireUsable: vi.fn(),
    client: { auth: { getSession, getClaims, getUser, admin: { signOut } } },
    configuration: { supabaseUrl },
    clearAuthCookies,
  } as unknown as StaffAuthRequest;
  return {
    auth,
    events,
    claims,
    user,
    stored,
    signed,
    live,
    revocation,
    getSession,
    getClaims,
    getUser,
    signOut,
    clearAuthCookies,
  };
}

async function expectDenied(operation: Promise<unknown>) {
  await expect(operation).rejects.toMatchObject({
    name: "RequestDenied",
    status: 401,
    message: "This request could not be accepted.",
  });
}

function expectAdmissionDenied(identity: VerifiedStaffIdentity, aal2 = true) {
  expect(() => requireVerifiedStaffIdentity(identity, aal2)).toThrow(RequestDenied);
  expect(() => requireVerifiedStaffIdentity(identity, aal2)).toThrow(
    "This request could not be accepted.",
  );
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("failed-initiation cleanup (request-produced token; execution deferred)", () => {
  it("uses only the supplied token with local scope, then clears cookies without granting identity", async () => {
    const f = fixture();
    await expect(discardNewStaffSession(f.auth, "synthetic-newly-returned-token")).resolves.toBe(
      true,
    );
    expect(f.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-newly-returned-token", "local");
    expect(f.events).toEqual(["signOut", "clear"]);
    expect(f.clearAuthCookies).toHaveBeenCalledTimes(1);
    expect(f.getSession).not.toHaveBeenCalled();
    expect(f.getClaims).not.toHaveBeenCalled();
    expect(f.getUser).not.toHaveBeenCalled();
    expectAdmissionDenied(
      Object.freeze({
        userId,
        authSessionId: sessionId,
        assurance: "aal2",
        expiresAt: now + 300_000,
      }),
    );
    // Synthetic supplied-token provenance is a caller contract, not a cryptographic proof.
    // Cookie expiry and a provider acknowledgement do not prove server revocation.
  });

  it.each([undefined, ""])(
    "clears cookies without inferring a token when supplied %s",
    async (missingToken) => {
      const f = fixture();
      await expect(discardNewStaffSession(f.auth, missingToken)).resolves.toBe(false);
      expect(f.events).toEqual(["clear"]);
      expect(f.clearAuthCookies).toHaveBeenCalledTimes(1);
      expect(f.signOut).not.toHaveBeenCalled();
      expect(f.getSession).not.toHaveBeenCalled();
      expect(f.getClaims).not.toHaveBeenCalled();
      expect(f.getUser).not.toHaveBeenCalled();
    },
  );

  it.each([null, 7, {}, []])("never coerces a nonstring cleanup token (%#)", async (value) => {
    const f = fixture();
    expect(await discardNewStaffSession(f.auth, value as string)).toBe(false);
    expect(f.events).toEqual(["clear"]);
    expect(f.signOut).not.toHaveBeenCalled();
    expect(f.getSession).not.toHaveBeenCalled();
  });

  it.each(["rejected", "lost reply"] as const)(
    "does not acknowledge or retry a %s, but still clears cookies",
    async (outcome) => {
      const f = fixture();
      if (outcome === "rejected") f.revocation.error = new Error("Synthetic provider rejection");
      else
        f.signOut.mockImplementationOnce(async () => {
          f.events.push("signOut");
          throw new Error("Synthetic lost reply");
        });
      await expect(discardNewStaffSession(f.auth, "synthetic-newly-returned-token")).resolves.toBe(
        false,
      );
      expect(f.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-newly-returned-token", "local");
      expect(f.events).toEqual(["signOut", "clear"]);
      expect(f.clearAuthCookies).toHaveBeenCalledTimes(1);
      expect(f.getSession).not.toHaveBeenCalled();
      expect(f.getClaims).not.toHaveBeenCalled();
      expect(f.getUser).not.toHaveBeenCalled();
    },
  );

  it("awaits the sole provider attempt before clearing cookies and returning", async () => {
    const f = fixture();
    let reply!: (value: { error: Error | null }) => void;
    f.signOut.mockImplementationOnce(() => {
      f.events.push("signOut");
      return new Promise((resolve) => {
        reply = resolve;
      });
    });
    let settled = false;
    const cleanup = discardNewStaffSession(f.auth, token).then((acknowledged) => {
      settled = true;
      return acknowledged;
    });
    expect(f.events).toEqual(["signOut"]);
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    reply({ error: null });
    await expect(cleanup).resolves.toBe(true);
    expect(f.events).toEqual(["signOut", "clear"]);
    expect(f.signOut).toHaveBeenCalledTimes(1);
  });
});

describe("private live identity orchestration (mocked SDK seams; execution deferred)", () => {
  it("validates the acknowledged token without reading or substituting SDK storage", async () => {
    const f = fixture();
    const acknowledgedToken = "synthetic-acknowledged-token";
    f.getSession.mockRejectedValueOnce(new Error("Storage must not be read"));
    const identity = await verifyStaffTokenIdentity(f.auth, acknowledgedToken);
    expect(f.events).toEqual(["claims", "user"]);
    expect(f.getSession).not.toHaveBeenCalled();
    expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(acknowledgedToken);
    expect(f.getUser).toHaveBeenCalledExactlyOnceWith(acknowledgedToken);
    expect(Object.isFrozen(identity)).toBe(true);
    expect(() => requireVerifiedStaffIdentity(identity)).not.toThrow();
    await expect(requestAuthRevocation(f.auth, identity, "local")).resolves.toEqual({
      acknowledged: true,
    });
    expect(f.signOut).toHaveBeenCalledExactlyOnceWith(acknowledgedToken, "local");
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
  });

  it.each([undefined, null, "", 7, {}, [], { toString: () => token }])(
    "rejects malformed acknowledged tokens without storage fallback (%#)",
    async (value) => {
      const f = fixture();
      await expectDenied(verifyStaffTokenIdentity(f.auth, value));
      expect(f.events).toEqual([]);
      for (const call of [f.getSession, f.getClaims, f.getUser, f.signOut, f.clearAuthCookies])
        expect(call).not.toHaveBeenCalled();
    },
  );

  it.each(["claims", "user"] as const)(
    "does not retry or fall back to storage after an acknowledged-token %s lookup is lost",
    async (stage) => {
      const f = fixture();
      const failure = new Error("Synthetic acknowledged-token lookup failure");
      (stage === "claims" ? f.getClaims : f.getUser).mockImplementationOnce(async () => {
        f.events.push(stage);
        throw failure;
      });
      await expect(verifyStaffTokenIdentity(f.auth, token)).rejects.toBe(failure);
      expect(f.events).toEqual(stage === "claims" ? ["claims"] : ["claims", "user"]);
      expect(f.getSession).not.toHaveBeenCalled();
      expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
      expect(f.getUser).toHaveBeenCalledTimes(stage === "user" ? 1 : 0);
      expect(f.signOut).not.toHaveBeenCalled();
    },
  );

  it("retains request-local authority for acknowledged-token identities", async () => {
    const first = fixture();
    const second = fixture();
    const identity = await verifyStaffTokenIdentity(first.auth, token);
    await expectDenied(requestAuthRevocation(second.auth, identity, "local"));
    await expectDenied(requestPreAdmissionAuthRevocation(second.auth, identity));
    expect(first.signOut).not.toHaveBeenCalled();
    expect(second.events).toEqual([]);
  });

  it("verifies signed claims then live user for exactly the stored token, never the stored user", async () => {
    const f = fixture();
    const identity = await verifyStaffIdentity(f.auth);
    expect(f.events).toEqual(["session", "claims", "user"]);
    expect(f.getSession).toHaveBeenCalledExactlyOnceWith();
    expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
    expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
    expect(identity).toEqual({
      userId,
      authSessionId: sessionId,
      assurance: "aal2",
      expiresAt: now + 300_000,
    });
    expect(Object.isFrozen(identity)).toBe(true);
    expect(() => requireVerifiedStaffIdentity(identity)).not.toThrow();
    expect(f.signOut).not.toHaveBeenCalled();
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
    // Signature, hosted identity, staff membership and original issuance are not proven by mocks.
  });

  it("stops absent, empty or errored session sources before signed/live lookup", async () => {
    for (const variant of ["absent", "empty", "error"] as const) {
      const f = fixture();
      if (variant === "absent") f.stored.data.session = null;
      if (variant === "empty") f.stored.data.session!.access_token = "";
      if (variant === "error") f.stored.error = new Error("Synthetic session rejection");
      await expectDenied(verifyStaffIdentity(f.auth));
      expect(f.events).toEqual(["session"]);
      expect(f.getClaims).not.toHaveBeenCalled();
      expect(f.getUser).not.toHaveBeenCalled();
      expect(f.signOut).not.toHaveBeenCalled();
    }
  });

  it.each([null, 7, {}, [], { toString: () => token }])(
    "rejects nonstring stored tokens before verification (%#)",
    async (value) => {
      const f = fixture();
      f.stored.data.session!.access_token = value as string;
      await expectDenied(verifyStaffIdentity(f.auth));
      expect(f.events).toEqual(["session"]);
      expect(f.getClaims).not.toHaveBeenCalled();
      expect(f.getUser).not.toHaveBeenCalled();
    },
  );
  it.each(["session", "claims", "user"] as const)(
    "requires an explicit null error from %s",
    async (stage) => {
      const f = fixture();
      if (stage === "session") f.stored.error = undefined as unknown as Error;
      if (stage === "claims") f.signed.error = undefined as unknown as Error;
      if (stage === "user") f.live.error = undefined as unknown as Error;
      await expectDenied(verifyStaffIdentity(f.auth));
      expect(f.signOut).not.toHaveBeenCalled();
    },
  );
  it("refuses to revoke a genuine identity through another request adapter", async () => {
    const first = fixture();
    const second = fixture();
    const identity = await verifyStaffIdentity(first.auth);
    await expectDenied(requestAuthRevocation(second.auth, identity, "local"));
    await expectDenied(requestPreAdmissionAuthRevocation(second.auth, identity));
    expect(first.signOut).not.toHaveBeenCalled();
    expect(second.signOut).not.toHaveBeenCalled();
  });

  it("stops missing or rejected signed claims before live lookup", async () => {
    for (const variant of ["absent", "error"] as const) {
      const f = fixture();
      if (variant === "absent") f.signed.data = null;
      else f.signed.error = new Error("Synthetic signature rejection");
      await expectDenied(verifyStaffIdentity(f.auth));
      expect(f.events).toEqual(["session", "claims"]);
      expect(f.getUser).not.toHaveBeenCalled();
      expect(f.signOut).not.toHaveBeenCalled();
    }
  });

  it("rejects absent/rejected live users and same-token identity mismatches", async () => {
    for (const variant of ["absent", "error", "mismatch", "expired", "unconfirmed"] as const) {
      const f = fixture();
      if (variant === "absent") f.live.data.user = null;
      if (variant === "error") f.live.error = new Error("Synthetic live rejection");
      if (variant === "mismatch") f.user.id = "10000000-0000-4000-8000-000000000003";
      if (variant === "expired") f.claims.exp = now / 1000;
      if (variant === "unconfirmed") f.user.email_confirmed_at = undefined;
      await expectDenied(verifyStaffIdentity(f.auth));
      expect(f.events).toEqual(["session", "claims", "user"]);
      expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
      expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
      expect(f.signOut).not.toHaveBeenCalled();
    }
  });

  it("does not retry or switch tokens after an SDK lookup throws", async () => {
    for (const stage of ["session", "claims", "user"] as const) {
      const f = fixture();
      const failure = new Error("Synthetic transport failure");
      if (stage === "session") f.getSession.mockRejectedValueOnce(failure);
      if (stage === "claims") f.getClaims.mockRejectedValueOnce(failure);
      if (stage === "user") f.getUser.mockRejectedValueOnce(failure);
      await expect(verifyStaffIdentity(f.auth)).rejects.toBe(failure);
      expect(f.getSession).toHaveBeenCalledTimes(1);
      expect(f.getClaims).toHaveBeenCalledTimes(stage === "session" ? 0 : 1);
      expect(f.getUser).toHaveBeenCalledTimes(stage === "user" ? 1 : 0);
      expect(f.signOut).not.toHaveBeenCalled();
    }
  });

  it("requires the exact verified object association, not matching fields or a frozen clone", async () => {
    const f = fixture();
    const identity = await verifyStaffIdentity(f.auth);
    for (const forged of [{ ...identity }, Object.freeze({ ...identity })]) {
      expectAdmissionDenied(forged);
      expectAdmissionDenied(forged, false);
      await expectDenied(requestAuthRevocation(f.auth, forged, "local"));
      await expectDenied(requestPreAdmissionAuthRevocation(f.auth, forged));
    }
    expect(f.signOut).not.toHaveBeenCalled();
  });

  it("defaults to aal2 admission while permitting only the explicit pre-admission aal1 check", async () => {
    const f = fixture("aal1");
    const identity = await verifyStaffIdentity(f.auth);
    expectAdmissionDenied(identity);
    expect(() => requireVerifiedStaffIdentity(identity, false)).not.toThrow();
    await expectDenied(requestAuthRevocation(f.auth, identity, "local"));
    await expectDenied(requestAuthRevocation(f.auth, identity, "global"));
    expect(f.signOut).not.toHaveBeenCalled();
    await expect(requestPreAdmissionAuthRevocation(f.auth, identity)).resolves.toEqual({
      acknowledged: true,
    });
    expect(f.signOut).toHaveBeenCalledExactlyOnceWith(token, "local");
  });

  it("rechecks expiry before admission or either revocation path", async () => {
    const f = fixture();
    const identity = await verifyStaffIdentity(f.auth);
    vi.mocked(Date.now).mockReturnValue(identity.expiresAt);
    expectAdmissionDenied(identity);
    expectAdmissionDenied(identity, false);
    await expectDenied(requestAuthRevocation(f.auth, identity, "global"));
    await expectDenied(requestPreAdmissionAuthRevocation(f.auth, identity));
    expect(f.signOut).not.toHaveBeenCalled();
  });

  it.each(["local", "global"] as const)(
    "uses the associated USER token and exact %s scope",
    async (scope) => {
      const f = fixture();
      const identity = await verifyStaffIdentity(f.auth);
      await expect(requestAuthRevocation(f.auth, identity, scope)).resolves.toEqual({
        acknowledged: true,
      });
      expect(f.signOut).toHaveBeenCalledExactlyOnceWith(token, scope);
      expect(f.clearAuthCookies).not.toHaveBeenCalled();
      // Cookie policy/private durable denial belongs to HTTP/database orchestration, not this wrapper.
    },
  );

  it("retains separate token associations for equivalent identity projections", async () => {
    const first = fixture("aal2", "synthetic-first-user-token");
    const second = fixture("aal2", "synthetic-second-user-token");
    const firstIdentity = await verifyStaffIdentity(first.auth);
    const secondIdentity = await verifyStaffIdentity(second.auth);
    expect(firstIdentity).toEqual(secondIdentity);
    expect(firstIdentity).not.toBe(secondIdentity);
    await requestAuthRevocation(first.auth, firstIdentity, "local");
    await requestAuthRevocation(second.auth, secondIdentity, "global");
    expect(first.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-first-user-token", "local");
    expect(second.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-second-user-token", "global");
  });

  it("does not call provider rejection an acknowledgement or automatically retry it", async () => {
    for (const preAdmission of [false, true]) {
      const f = fixture();
      const identity = await verifyStaffIdentity(f.auth);
      f.revocation.error = new Error("Synthetic provider rejection");
      const operation = preAdmission
        ? requestPreAdmissionAuthRevocation(f.auth, identity)
        : requestAuthRevocation(f.auth, identity, "global");
      await expect(operation).resolves.toEqual({ acknowledged: false });
      expect(f.signOut).toHaveBeenCalledExactlyOnceWith(token, preAdmission ? "local" : "global");
      expect(f.clearAuthCookies).not.toHaveBeenCalled();
    }
  });

  it("propagates an unknown attempted revocation outcome without claiming success or retrying", async () => {
    for (const preAdmission of [false, true]) {
      const f = fixture();
      const identity = await verifyStaffIdentity(f.auth);
      const failure = new Error("Synthetic lost provider reply");
      f.signOut.mockRejectedValueOnce(failure);
      const operation = preAdmission
        ? requestPreAdmissionAuthRevocation(f.auth, identity)
        : requestAuthRevocation(f.auth, identity, "local");
      await expect(operation).rejects.toBe(failure);
      expect(f.signOut).toHaveBeenCalledTimes(1);
      expect(f.clearAuthCookies).not.toHaveBeenCalled();
    }
  });
});
