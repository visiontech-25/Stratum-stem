import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtPayload, User } from "@supabase/supabase-js";
import type { AccountAuthRequest } from "./account-auth-request";
import type { VerifiedAccountIdentity } from "./account-identity-validation";
import { AccountRequestDenied } from "./account-request-security";
import {
  discardNewAccountSession,
  revokeVerifiedAccountSession,
  verifyAccountIdentity,
} from "./account-live-identity";

vi.mock("server-only", () => ({}));

const now = 1_900_000_000_000;
const userId = "10000000-0000-4000-8000-000000000001";
const sessionId = "20000000-0000-4000-8000-000000000002";
const token = "synthetic-request-access-token";
const supabaseUrl = "https://project.supabase.co";

function fixture() {
  const events: string[] = [];
  const controller = new AbortController();
  const requireUsable = vi.fn<() => void>();
  const claims: JwtPayload = {
    iss: `${supabaseUrl}/auth/v1`,
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    aal: "aal1",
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
  // Only the wrapper's consumed fields are mocked. No SDK client or network is instantiated.
  const stored = {
    data: {
      session: { access_token: token, user: { id: "untrusted-cookie-user" } } as {
        access_token: string;
        user: { id: string };
      } | null,
    },
    error: null as Error | null,
  };
  const signed = { data: { claims } as { claims: JwtPayload } | null, error: null as Error | null };
  const live = { data: { user: user as User | null }, error: null as Error | null };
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
  const signOut = vi.fn<(accessToken: string, scope: "local") => Promise<{ error: Error | null }>>(
    async () => {
      events.push("signOut");
      return { error: null as Error | null };
    },
  );
  const clearAuthCookies = vi.fn(() => {
    events.push("clear");
  });
  const auth = {
    request: new Request("https://public.example.invalid/account", { signal: controller.signal }),
    requireUsable,
    client: { auth: { getSession, getClaims, getUser, admin: { signOut } } },
    configuration: { supabaseUrl },
    clearAuthCookies,
  } as unknown as AccountAuthRequest;
  return {
    auth,
    controller,
    requireUsable,
    events,
    stored,
    signed,
    live,
    claims,
    user,
    getSession,
    getClaims,
    getUser,
    signOut,
    clearAuthCookies,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function pendingLookup(f: ReturnType<typeof fixture>, stage: "claims" | "user") {
  const entered = deferred<void>();
  if (stage === "claims") {
    const reply = deferred<typeof f.signed>();
    f.getClaims.mockImplementationOnce(async () => {
      f.events.push("claims");
      entered.resolve();
      return reply.promise;
    });
    return {
      entered: entered.promise,
      settle: () => reply.resolve(f.signed),
      reject: reply.reject,
    };
  }
  const reply = deferred<typeof f.live>();
  f.getUser.mockImplementationOnce(async () => {
    f.events.push("user");
    entered.resolve();
    return reply.promise;
  });
  return { entered: entered.promise, settle: () => reply.resolve(f.live), reject: reply.reject };
}

async function expectDenied(operation: Promise<unknown>) {
  await expect(operation).rejects.toMatchObject({
    name: "AccountRequestDenied",
    status: 401,
    message: "This account request could not be accepted.",
  });
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("live account identity orchestration (mocked SDK seams; execution deferred)", () => {
  it("denies an aborted request before reading a stored token", async () => {
    const f = fixture();
    f.controller.abort();
    await expectDenied(verifyAccountIdentity(f.auth));
    expect(f.events).toEqual([]);
  });

  it.each(["claims", "user"] as const)(
    "denies cancellation while awaiting %s without adopting its identity",
    async (stage) => {
      const f = fixture();
      const pending = pendingLookup(f, stage);
      const operation = verifyAccountIdentity(f.auth);
      const denied = expectDenied(operation);
      await pending.entered;
      f.controller.abort();
      pending.settle();
      await denied;
      expect(f.events).toEqual(
        stage === "claims" ? ["session", "claims"] : ["session", "claims", "user"],
      );
      expect(f.signOut).not.toHaveBeenCalled();
      expect(f.clearAuthCookies).not.toHaveBeenCalled();
    },
  );

  it("denies a poisoned adapter after a live lookup before associating the identity", async () => {
    const f = fixture();
    const pending = pendingLookup(f, "user");
    const operation = verifyAccountIdentity(f.auth);
    const denied = expectDenied(operation);
    await pending.entered;
    f.requireUsable.mockImplementation(() => {
      throw new AccountRequestDenied(401);
    });
    pending.settle();
    await denied;
    expect(f.signOut).not.toHaveBeenCalled();
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
  });

  it("verifies claims then live user for exactly the cookie-sourced token, never the cookie user", async () => {
    const f = fixture();
    const result = await verifyAccountIdentity(f.auth);
    expect(f.events).toEqual(["session", "claims", "user"]);
    expect(f.getSession).toHaveBeenCalledExactlyOnceWith();
    expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
    expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
    expect(result).toEqual({
      userId,
      authSessionId: sessionId,
      assurance: "aal1",
      expiresAt: now + 300_000,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(f.signOut).not.toHaveBeenCalled();
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
  });

  it("denies absent/empty/error session sources before signed or live lookup", async () => {
    for (const variant of ["absent", "empty", "error"] as const) {
      const f = fixture();
      if (variant === "absent") f.stored.data.session = null;
      if (variant === "empty") f.stored.data.session!.access_token = "";
      if (variant === "error") f.stored.error = new Error("synthetic SDK failure");
      await expectDenied(verifyAccountIdentity(f.auth));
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
      await expectDenied(verifyAccountIdentity(f.auth));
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
      await expectDenied(verifyAccountIdentity(f.auth));
      expect(f.signOut).not.toHaveBeenCalled();
    },
  );
  it("rejects cross-request adapters or expired genuine identities before provider logout", async () => {
    const first = fixture();
    const second = fixture();
    const identity = await verifyAccountIdentity(first.auth);
    await expectDenied(revokeVerifiedAccountSession(second.auth, identity));
    vi.mocked(Date.now).mockReturnValue(identity.expiresAt);
    await expectDenied(revokeVerifiedAccountSession(first.auth, identity));
    expect(first.signOut).not.toHaveBeenCalled();
    expect(second.signOut).not.toHaveBeenCalled();
  });

  it("denies absent/error signed claims before live lookup", async () => {
    for (const variant of ["absent", "error"] as const) {
      const f = fixture();
      if (variant === "absent") f.signed.data = null;
      else f.signed.error = new Error("synthetic SDK failure");
      await expectDenied(verifyAccountIdentity(f.auth));
      expect(f.events).toEqual(["session", "claims"]);
      expect(f.getUser).not.toHaveBeenCalled();
      expect(f.signOut).not.toHaveBeenCalled();
    }
  });

  it("denies absent/error live user without falling back to signed or cookie metadata", async () => {
    for (const variant of ["absent", "error", "different-user", "unconfirmed"] as const) {
      const f = fixture();
      if (variant === "absent") f.live.data.user = null;
      if (variant === "error") f.live.error = new Error("synthetic SDK failure");
      if (variant === "different-user") f.user.id = "30000000-0000-4000-8000-000000000003";
      if (variant === "unconfirmed") f.user.email_confirmed_at = undefined;
      await expectDenied(verifyAccountIdentity(f.auth));
      expect(f.events).toEqual(["session", "claims", "user"]);
      expect(f.signOut).not.toHaveBeenCalled();
    }
  });

  it("does not accept a wrong configured issuer even after both SDK lookups return data", async () => {
    const f = fixture();
    f.claims.iss = "https://other-project.supabase.co/auth/v1";
    await expectDenied(verifyAccountIdentity(f.auth));
    expect(f.events).toEqual(["session", "claims", "user"]);
  });

  it("propagates rejected SDK lookups without continuing or manufacturing an identity", async () => {
    for (const stage of ["session", "claims", "user"] as const) {
      const f = fixture();
      const failure = new Error("synthetic rejected lookup");
      const mock =
        stage === "session" ? f.getSession : stage === "claims" ? f.getClaims : f.getUser;
      mock.mockRejectedValueOnce(failure);
      await expect(verifyAccountIdentity(f.auth)).rejects.toBe(failure);
      expect(f.signOut).not.toHaveBeenCalled();
      if (stage === "session") expect(f.getClaims).not.toHaveBeenCalled();
      if (stage !== "user") expect(f.getUser).not.toHaveBeenCalled();
    }
  });

  describe.each(["claims", "user"] as const)(
    "pending %s lookup (synthetic SDK and clock; authored, NOT RUN)",
    (stage) => {
      it("keeps the originally captured token while later cookie state changes", async () => {
        const f = fixture();
        const pending = pendingLookup(f, stage);
        const operation = verifyAccountIdentity(f.auth);
        await pending.entered;
        expect(f.getSession).toHaveBeenCalledExactlyOnceWith();
        expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
        if (stage === "claims") expect(f.getUser).not.toHaveBeenCalled();
        else expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
        expect(f.signOut).not.toHaveBeenCalled();
        expect(f.clearAuthCookies).not.toHaveBeenCalled();
        f.stored.data.session!.access_token = "synthetic-later-cookie-token";
        f.stored.data.session!.user.id = "synthetic-later-cookie-user";
        pending.settle();
        const identity = await operation;
        expect(identity).toEqual({
          userId,
          authSessionId: sessionId,
          assurance: "aal1",
          expiresAt: now + 300_000,
        });
        expect(Object.isFrozen(identity)).toBe(true);
        expect(f.events).toEqual(["session", "claims", "user"]);
        expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
        expect(await revokeVerifiedAccountSession(f.auth, identity)).toBe(true);
        expect(f.signOut).toHaveBeenCalledExactlyOnceWith(token, "local");
        expect(f.getSession).toHaveBeenCalledTimes(1);
        expect(f.clearAuthCookies).not.toHaveBeenCalled();
      });

      it.each([-1, 0, 1])(
        "checks expiry after settlement at %i ms relative to expiry",
        async (offset) => {
          const f = fixture();
          const pending = pendingLookup(f, stage);
          const operation = verifyAccountIdentity(f.auth);
          const settlement = operation.then(
            (identity) => ({ identity }),
            (failure: unknown) => ({ failure }),
          );
          await pending.entered;
          vi.mocked(Date.now).mockReturnValue(now + 300_000 + offset);
          pending.settle();
          const result = await settlement;
          if (offset < 0) {
            expect(result).toEqual({
              identity: {
                userId,
                authSessionId: sessionId,
                assurance: "aal1",
                expiresAt: now + 300_000,
              },
            });
            if (!("identity" in result)) throw new Error("Expected synthetic fresh identity");
            expect(Object.isFrozen(result.identity)).toBe(true);
            // The returned object is not evergreen authority: revocation checks expiry again before dispatch.
            vi.mocked(Date.now).mockReturnValue(result.identity.expiresAt);
            await expectDenied(revokeVerifiedAccountSession(f.auth, result.identity));
          } else {
            expect(result).toMatchObject({
              failure: { name: "AccountRequestDenied", status: 401 },
            });
            if (!("failure" in result))
              throw new Error("Expected synthetic expired identity denial");
            expect(result.failure).toBeInstanceOf(AccountRequestDenied);
            expect(result.failure).not.toHaveProperty("cause");
          }
          expect(f.events).toEqual(["session", "claims", "user"]);
          expect(f.getSession).toHaveBeenCalledExactlyOnceWith();
          expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
          expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
          expect(f.signOut).not.toHaveBeenCalled();
          expect(f.clearAuthCookies).not.toHaveBeenCalled();
          // Clock jumps model validation-time freshness, not real provider/network timing or cancellation.
        },
      );

      it.each(["issued-at", "not-before", "email-confirmation"] as const)(
        "refuses future %s authority after a backward clock change",
        async (field) => {
          const f = fixture();
          if (field === "issued-at") f.claims.iat = now / 1000;
          if (field === "not-before") f.claims.nbf = now / 1000;
          if (field === "email-confirmation")
            f.user.email_confirmed_at = new Date(now).toISOString();
          const pending = pendingLookup(f, stage);
          const denied = expectDenied(verifyAccountIdentity(f.auth));
          await pending.entered;
          vi.mocked(Date.now).mockReturnValue(now - 1);
          pending.settle();
          await denied;
          expect(f.events).toEqual(["session", "claims", "user"]);
          expect(f.getSession).toHaveBeenCalledExactlyOnceWith();
          expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
          expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
          expect(f.signOut).not.toHaveBeenCalled();
          expect(f.clearAuthCookies).not.toHaveBeenCalled();
        },
      );

      it.each(["returned-error", "missing-data", "rejected"] as const)(
        "does not fall back to a later cookie token after a %s reply",
        async (failureKind) => {
          const f = fixture();
          const pending = pendingLookup(f, stage);
          const failure = new Error("synthetic delayed SDK rejection");
          const operation = verifyAccountIdentity(f.auth);
          const denial =
            failureKind === "rejected"
              ? expect(operation).rejects.toBe(failure)
              : expectDenied(operation);
          await pending.entered;
          f.stored.data.session!.access_token = "synthetic-later-cookie-token";
          if (failureKind === "rejected") pending.reject(failure);
          else {
            if (stage === "claims") {
              if (failureKind === "returned-error") f.signed.error = failure;
              else f.signed.data = null;
            } else {
              if (failureKind === "returned-error") f.live.error = failure;
              else f.live.data.user = null;
            }
            pending.settle();
          }
          await denial;
          expect(f.events).toEqual(
            stage === "claims" ? ["session", "claims"] : ["session", "claims", "user"],
          );
          expect(f.getSession).toHaveBeenCalledExactlyOnceWith();
          expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(token);
          if (stage === "claims") expect(f.getUser).not.toHaveBeenCalled();
          else expect(f.getUser).toHaveBeenCalledExactlyOnceWith(token);
          expect(f.signOut).not.toHaveBeenCalled();
          expect(f.clearAuthCookies).not.toHaveBeenCalled();
          // Rejected SDK errors propagate here; HTTP sanitization belongs to the calling boundary.
        },
      );
    },
  );

  it("keeps overlapping request adapters and captured tokens separate across out-of-order lookup replies", async () => {
    const first = fixture();
    const second = fixture();
    second.stored.data.session!.access_token = "synthetic-second-token";
    const firstPending = pendingLookup(first, "claims");
    const secondPending = pendingLookup(second, "user");
    const firstOperation = verifyAccountIdentity(first.auth);
    const secondOperation = verifyAccountIdentity(second.auth);
    await Promise.all([firstPending.entered, secondPending.entered]);
    first.stored.data.session!.access_token = "synthetic-first-later-token";
    second.stored.data.session!.access_token = "synthetic-second-later-token";
    secondPending.settle();
    const two = await secondOperation;
    expect(first.getUser).not.toHaveBeenCalled();
    firstPending.settle();
    const one = await firstOperation;
    expect(one).toEqual(two);
    expect(one).not.toBe(two);
    await expectDenied(revokeVerifiedAccountSession(first.auth, two));
    await expectDenied(revokeVerifiedAccountSession(second.auth, one));
    expect(first.signOut).not.toHaveBeenCalled();
    expect(second.signOut).not.toHaveBeenCalled();
    await revokeVerifiedAccountSession(first.auth, one);
    await revokeVerifiedAccountSession(second.auth, two);
    expect(first.getClaims).toHaveBeenCalledExactlyOnceWith(token);
    expect(first.getUser).toHaveBeenCalledExactlyOnceWith(token);
    expect(second.getClaims).toHaveBeenCalledExactlyOnceWith("synthetic-second-token");
    expect(second.getUser).toHaveBeenCalledExactlyOnceWith("synthetic-second-token");
    expect(first.signOut).toHaveBeenCalledExactlyOnceWith(token, "local");
    expect(second.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-second-token", "local");
    expect(first.getSession).toHaveBeenCalledTimes(1);
    expect(second.getSession).toHaveBeenCalledTimes(1);
    expect(first.clearAuthCookies).not.toHaveBeenCalled();
    expect(second.clearAuthCookies).not.toHaveBeenCalled();
    // In-process provenance only, not cross-tab supersession or durable identity serialization.
  });

  it("does not overwrite an earlier identity association when the same adapter verifies another token", async () => {
    const f = fixture();
    const pending = pendingLookup(f, "claims");
    const firstOperation = verifyAccountIdentity(f.auth);
    await pending.entered;
    f.stored.data.session!.access_token = "synthetic-second-token";
    const two = await verifyAccountIdentity(f.auth);
    pending.settle();
    const one = await firstOperation;
    expect(one).toEqual(two);
    expect(one).not.toBe(two);
    await revokeVerifiedAccountSession(f.auth, two);
    await revokeVerifiedAccountSession(f.auth, one);
    expect(f.getSession).toHaveBeenCalledTimes(2);
    expect(f.getClaims.mock.calls).toEqual([[token], ["synthetic-second-token"]]);
    expect(f.getUser.mock.calls).toEqual([["synthetic-second-token"], [token]]);
    expect(f.signOut.mock.calls).toEqual([
      ["synthetic-second-token", "local"],
      [token, "local"],
    ]);
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
    // The wrapper is not a lock or browser success-cookie compare-and-set mechanism.
  });

  it("revokes only the token privately associated with the returned identity object", async () => {
    const f = fixture();
    const identity = await verifyAccountIdentity(f.auth);
    f.stored.data.session!.access_token = "synthetic-later-cookie-token";
    f.events.length = 0;
    expect(await revokeVerifiedAccountSession(f.auth, identity)).toBe(true);
    expect(f.signOut).toHaveBeenCalledExactlyOnceWith(token, "local");
    expect(f.events).toEqual(["signOut"]);
    expect(f.getSession).toHaveBeenCalledTimes(1);
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
    // This is acknowledgement of the mocked call, not real provider or access-JWT revocation.
  });

  it("rejects copied/constructed identities without attempting provider revocation", async () => {
    const f = fixture();
    const identity = await verifyAccountIdentity(f.auth);
    for (const unverified of [
      { ...identity },
      Object.freeze({ ...identity }),
    ] as VerifiedAccountIdentity[]) {
      await expect(revokeVerifiedAccountSession(f.auth, unverified)).rejects.toBeInstanceOf(
        AccountRequestDenied,
      );
      await expectDenied(revokeVerifiedAccountSession(f.auth, unverified));
    }
    expect(f.signOut).not.toHaveBeenCalled();
  });

  it("keeps separate verified identity objects associated with their respective tokens", async () => {
    const first = fixture();
    const second = fixture();
    second.stored.data.session!.access_token = "synthetic-second-token";
    const one = await verifyAccountIdentity(first.auth);
    const two = await verifyAccountIdentity(second.auth);
    expect(one).toEqual(two);
    expect(one).not.toBe(two);
    await revokeVerifiedAccountSession(first.auth, one);
    await revokeVerifiedAccountSession(second.auth, two);
    expect(first.signOut).toHaveBeenCalledExactlyOnceWith(token, "local");
    expect(second.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-second-token", "local");
    // Exact in-process adapter association is enforced; membership, durable authority
    // and cross-tab/browser identity serialization are not established by this WeakMap.
  });

  it("distinguishes returned provider error from a thrown revocation failure", async () => {
    const f = fixture();
    const identity = await verifyAccountIdentity(f.auth);
    f.signOut.mockResolvedValueOnce({ error: new Error("synthetic returned failure") });
    expect(await revokeVerifiedAccountSession(f.auth, identity)).toBe(false);
    const failure = new Error("synthetic thrown failure");
    f.signOut.mockRejectedValueOnce(failure);
    await expect(revokeVerifiedAccountSession(f.auth, identity)).rejects.toBe(failure);
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
  });
});

describe("new-session cleanup (synthetic request-produced token only; execution deferred)", () => {
  it("clears cookies without discovering or cancelling an existing cookie session when no new token exists", async () => {
    for (const absent of [undefined, ""]) {
      const f = fixture();
      expect(await discardNewAccountSession(f.auth, absent)).toBe(false);
      expect(f.events).toEqual(["clear"]);
      expect(f.getSession).not.toHaveBeenCalled();
      expect(f.signOut).not.toHaveBeenCalled();
      expect(f.clearAuthCookies).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects nonstring cleanup tokens without lookup or provider calls", async () => {
    for (const value of [null, 7, {}, ["synthetic-token"]]) {
      const f = fixture();
      expect(await discardNewAccountSession(f.auth, value as unknown as string)).toBe(false);
      expect(f.events).toEqual(["clear"]);
      expect(f.getSession).not.toHaveBeenCalled();
      expect(f.signOut).not.toHaveBeenCalled();
    }
  });

  it("waits for the one supplied-token cleanup before clearing cookies", async () => {
    const f = fixture();
    let resolve!: (value: { error: Error | null }) => void;
    const reply = new Promise<{ error: Error | null }>((done) => {
      resolve = done;
    });
    f.signOut.mockReturnValueOnce(reply);
    const operation = discardNewAccountSession(f.auth, "synthetic-new-operation-token");
    expect(f.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-new-operation-token", "local");
    expect(f.clearAuthCookies).not.toHaveBeenCalled();
    resolve({ error: null });
    await expect(operation).resolves.toBe(true);
    expect(f.clearAuthCookies).toHaveBeenCalledOnce();
    expect(f.getSession).not.toHaveBeenCalled();
  });

  it("returns provider acknowledgement and clears cookies afterwards", async () => {
    const f = fixture();
    expect(await discardNewAccountSession(f.auth, "synthetic-new-operation-token")).toBe(true);
    expect(f.signOut).toHaveBeenCalledExactlyOnceWith("synthetic-new-operation-token", "local");
    expect(f.events).toEqual(["signOut", "clear"]);
    expect(f.getSession).not.toHaveBeenCalled();
    expect(f.clearAuthCookies).toHaveBeenCalledTimes(1);
  });

  it("still clears cookies and reports false after returned or thrown provider errors", async () => {
    for (const variant of ["returned", "thrown"] as const) {
      const f = fixture();
      if (variant === "returned")
        f.signOut.mockResolvedValueOnce({ error: new Error("synthetic failure") });
      else f.signOut.mockRejectedValueOnce(new Error("synthetic failure"));
      expect(await discardNewAccountSession(f.auth, "synthetic-new-operation-token")).toBe(false);
      expect(f.clearAuthCookies).toHaveBeenCalledTimes(1);
      expect(f.getSession).not.toHaveBeenCalled();
    }
    // Cookie clearing is never accepted as provider acknowledgement.
  });
});
