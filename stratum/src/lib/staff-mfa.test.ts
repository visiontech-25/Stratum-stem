import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtPayload, User } from "@supabase/supabase-js";
import type { StaffAuthRequest } from "./staff-auth-request";
import { RequestDenied } from "./request-security";
import { verifyStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import {
  consumeStepUpProof,
  listAdmissionTotpFactors,
  verifyAdmissionTotp,
  verifySessionStepUp,
  type StaffStepUpProof,
} from "./staff-mfa";
import type { StaffSessionCommand } from "./staff-session-contract";

vi.mock("server-only", () => ({}));

// Synthetic SDK replies only; the real in-process association helpers are retained.
// These tests do not establish signed/challenge provenance or database effects.
const now = 1_900_000_000_000;
const userId = "10000000-0000-4000-8000-000000000001";
const sessionId = "20000000-0000-4000-8000-000000000002";
const factorId = "30000000-0000-4000-8000-000000000003";
const challengeId = "40000000-0000-4000-8000-000000000004";
const targetId = "50000000-0000-4000-8000-000000000005";
const digest = "a".repeat(64);
const code = "012345";
const command: StaffSessionCommand = { kind: "revoke", sessionId: targetId };
const supabaseUrl = "https://project.supabase.co";
const beforeToken = "synthetic-before-user-token";
const afterToken = "synthetic-after-user-token";

async function fixture() {
  const events: string[] = [];
  const beforeClaims: JwtPayload = {
    iss: `${supabaseUrl}/auth/v1`,
    sub: userId,
    aud: "authenticated",
    role: "authenticated",
    session_id: sessionId,
    aal: "aal1",
    iat: now / 1000 - 60,
    exp: now / 1000 + 300,
  };
  const beforeUser: User = {
    id: userId,
    aud: "authenticated",
    app_metadata: {},
    user_metadata: {},
    created_at: new Date(now - 120_000).toISOString(),
    email: "synthetic@example.invalid",
    email_confirmed_at: new Date(now - 60_000).toISOString(),
    is_anonymous: false,
  };
  const afterClaims: JwtPayload = { ...beforeClaims, aal: "aal2" };
  const afterUser: User = { ...beforeUser };
  let currentToken = beforeToken;
  const factors = {
    data: { totp: [{ id: factorId as unknown, status: "verified" }] } as {
      totp: { id: unknown; status: string }[];
    } | null,
    error: null as Error | null,
  };
  const challengeReply = {
    data: { id: challengeId as unknown, type: "totp" } as { id: unknown; type: string } | null,
    error: null as Error | null,
  };
  const verifyReply = {
    data: { access_token: afterToken as unknown, user: { id: "untrusted-returned-user" } } as {
      access_token: unknown;
      user: { id: string };
    } | null,
    error: null as Error | null,
  };
  const getSession = vi.fn(async () => {
    events.push("session");
    return { data: { session: { access_token: currentToken } }, error: null };
  });
  const getClaims = vi.fn(async (accessToken: string) => {
    events.push("claims");
    return {
      data: { claims: accessToken === beforeToken ? beforeClaims : afterClaims },
      error: null,
    };
  });
  const getUser = vi.fn(async (accessToken: string) => {
    events.push("user");
    return { data: { user: accessToken === beforeToken ? beforeUser : afterUser }, error: null };
  });
  const listFactors = vi.fn(async () => {
    events.push("factors");
    return factors;
  });
  const challenge = vi.fn<(input: { factorId: string }) => Promise<typeof challengeReply>>(
    async () => {
      events.push("challenge");
      return challengeReply;
    },
  );
  const verify = vi.fn<
    (input: { factorId: string; challengeId: string; code: string }) => Promise<typeof verifyReply>
  >(async () => {
    events.push("verify");
    if (!verifyReply.error) currentToken = afterToken;
    return verifyReply;
  });
  const auth = {
    request: new Request("https://staff.example.invalid/auth/admit"),
    requireUsable: vi.fn(),
    suppressAuthCookiePublication: vi.fn(),
    guardedDispatch: async <Result>(
      _operation: unknown,
      _token: string,
      requireFresh: () => void,
      work: () => Promise<Result>,
    ) => {
      requireFresh();
      const result = await work();
      requireFresh();
      return result;
    },
    configuration: { supabaseUrl },
    client: { auth: { getSession, getClaims, getUser, mfa: { listFactors, challenge, verify } } },
  } as unknown as StaffAuthRequest;
  const before = await verifyStaffIdentity(auth);
  events.length = 0;
  getSession.mockClear();
  getClaims.mockClear();
  getUser.mockClear();
  return {
    auth,
    before,
    events,
    afterClaims,
    afterUser,
    factors,
    challengeReply,
    verifyReply,
    getSession,
    getClaims,
    getUser,
    listFactors,
    challenge,
    verify,
  };
}

async function expectDenied(operation: Promise<unknown>, status: number) {
  await expect(operation).rejects.toMatchObject({
    name: "RequestDenied",
    status,
    message: "This request could not be accepted.",
  });
}

async function expectUnconfirmed(
  operation: Promise<unknown>,
  auth: StaffAuthRequest,
  stage: "factors" | "challenge" | "verify",
) {
  await expect(operation).rejects.toMatchObject({
    name: "StaffAuthDispatchFailure",
    operation: stage,
    dispatch: "attempted",
  });
  expect(auth.suppressAuthCookiePublication).toHaveBeenCalled();
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("private TOTP and step-up (mocked SDK seams; execution deferred)", () => {
  it("selects only the requested verified canonical TOTP factor and obtains its challenge from Auth", async () => {
    const f = await fixture();
    f.factors.data!.totp = [
      { id: factorId, status: "unverified" },
      { id: "not-a-uuid", status: "verified" },
      { id: { toString: () => factorId }, status: "verified" },
      { id: targetId, status: "verified" },
      { id: factorId, status: "verified" },
    ];
    const identity = await verifyAdmissionTotp(f.auth, f.before, code, factorId);
    expect(f.events).toEqual(["factors", "challenge", "verify", "claims", "user"]);
    expect(f.listFactors).toHaveBeenCalledExactlyOnceWith();
    expect(f.challenge).toHaveBeenCalledExactlyOnceWith({ factorId });
    expect(f.verify).toHaveBeenCalledExactlyOnceWith({ factorId, challengeId, code });
    expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(afterToken);
    expect(f.getUser).toHaveBeenCalledExactlyOnceWith(afterToken);
    expect(identity).toEqual({
      userId,
      authSessionId: sessionId,
      assurance: "aal2",
      expiresAt: now + 300_000,
    });
    expect(identity).not.toBe(f.before);
    expect(Object.isFrozen(identity)).toBe(true);
    // Admission returns identity only, not factor/challenge fields or a private membership grant.
  });

  it("publishes only unique canonical verified IDs and no challenge or secret", async () => {
    const f = await fixture();
    f.factors.data!.totp = [
      { id: factorId, status: "verified" },
      { id: targetId, status: "unverified" },
    ];
    expect(await listAdmissionTotpFactors(f.auth, f.before)).toEqual({
      factors: [{ id: factorId }],
    });
    expect(f.events).toEqual(["factors"]);
    expect(f.challenge).not.toHaveBeenCalled();
    expect(f.verify).not.toHaveBeenCalled();
  });

  it("rejects malformed, unknown, unverified or stale selected IDs without issuing a challenge", async () => {
    for (const selected of [
      undefined,
      null,
      7,
      "",
      "invalid",
      targetId,
      `${factorId}\n`,
      { toString: () => factorId },
    ]) {
      const f = await fixture();
      await expectDenied(
        verifyAdmissionTotp(f.auth, f.before, code, selected as string),
        selected === targetId ? 403 : 400,
      );
      expect(f.challenge).not.toHaveBeenCalled();
      expect(f.verify).not.toHaveBeenCalled();
    }
    const f = await fixture();
    f.factors.data!.totp[0].status = "unverified";
    await expectDenied(verifyAdmissionTotp(f.auth, f.before, code, factorId), 403);
    expect(f.challenge).not.toHaveBeenCalled();
  });

  it("rejects duplicate IDs, oversized lists and identity expiry while listing", async () => {
    for (const variant of ["duplicate", "oversized", "expired"] as const) {
      const f = await fixture();
      if (variant === "duplicate") f.factors.data!.totp.push({ id: factorId, status: "verified" });
      if (variant === "oversized")
        f.factors.data!.totp = Array.from({ length: 11 }, () => ({
          id: factorId,
          status: "verified",
        }));
      if (variant === "expired")
        f.listFactors.mockImplementationOnce(async () => {
          vi.mocked(Date.now).mockReturnValue(f.before.expiresAt);
          return f.factors;
        });
      if (variant === "expired")
        await expectDenied(listAdmissionTotpFactors(f.auth, f.before), 401);
      else await expectUnconfirmed(listAdmissionTotpFactors(f.auth, f.before), f.auth, "factors");
      expect(f.challenge).not.toHaveBeenCalled();
      vi.mocked(Date.now).mockReturnValue(now);
    }
  });

  it("skips malformed entries without coercion and requires an explicitly error-free factor reply", async () => {
    const f = await fixture();
    f.factors.data!.totp = [
      null,
      undefined,
      7,
      "factor",
      { id: factorId, status: "verified" },
    ] as unknown as NonNullable<typeof f.factors.data>["totp"];
    expect(await listAdmissionTotpFactors(f.auth, f.before)).toEqual({
      factors: [{ id: factorId }],
    });
    f.factors.error = undefined as unknown as Error;
    await expectUnconfirmed(listAdmissionTotpFactors(f.auth, f.before), f.auth, "factors");
    expect(f.challenge).not.toHaveBeenCalled();
    expect(f.verify).not.toHaveBeenCalled();
  });

  it("rejects a challenge or verification reply without an explicit null error", async () => {
    for (const stage of ["challenge", "verify"] as const) {
      const f = await fixture();
      if (stage === "challenge") f.challengeReply.error = undefined as unknown as Error;
      else f.verifyReply.error = undefined as unknown as Error;
      await expectUnconfirmed(verifyAdmissionTotp(f.auth, f.before, code, factorId), f.auth, stage);
      expect(f.getSession).not.toHaveBeenCalled();
      expect(f.verify).toHaveBeenCalledTimes(stage === "challenge" ? 0 : 1);
    }
  });

  it("does not submit a code after identity expiry during the challenge", async () => {
    const f = await fixture();
    f.challenge.mockImplementationOnce(async () => {
      f.events.push("challenge");
      vi.mocked(Date.now).mockReturnValue(f.before.expiresAt);
      return f.challengeReply;
    });
    await expectDenied(verifyAdmissionTotp(f.auth, f.before, code, factorId), 401);
    expect(f.events).toEqual(["factors", "challenge"]);
    expect(f.verify).not.toHaveBeenCalled();
    expect(f.getSession).not.toHaveBeenCalled();
  });

  it("refuses a genuine identity paired with a different request adapter before factor lookup", async () => {
    const first = await fixture();
    const second = await fixture();
    await expectDenied(listAdmissionTotpFactors(second.auth, first.before), 401);
    await expectDenied(verifyAdmissionTotp(second.auth, first.before, code, factorId), 401);
    expect(first.events).toEqual([]);
    expect(second.events).toEqual([]);
  });

  it("rejects unassociated or expired pre-step identities before MFA calls", async () => {
    for (const expired of [false, true]) {
      const f = await fixture();
      const before: VerifiedStaffIdentity = expired ? f.before : Object.freeze({ ...f.before });
      if (expired) vi.mocked(Date.now).mockReturnValue(f.before.expiresAt);
      await expectDenied(verifyAdmissionTotp(f.auth, before, code, factorId), 401);
      expect(f.events).toEqual([]);
      vi.mocked(Date.now).mockReturnValue(now);
    }
  });

  it("requires six literal digits without coercing, trimming or contacting MFA for bad codes", async () => {
    for (const input of [
      undefined,
      null,
      123456,
      "",
      "12345",
      "1234567",
      " 123456",
      "123456\n",
      "abcdef",
      { toString: () => code },
    ]) {
      const f = await fixture();
      await expectDenied(verifyAdmissionTotp(f.auth, f.before, input as string, factorId), 400);
      expect(f.events).toEqual([]);
    }
  });

  it("denies missing/rejected factors or lists with no verified canonical factor", async () => {
    for (const variant of [
      "absent",
      "error",
      "empty",
      "unverified",
      "invalid",
      "coercible",
    ] as const) {
      const f = await fixture();
      if (variant === "absent") f.factors.data = null;
      if (variant === "error") f.factors.error = new Error("Synthetic factor rejection");
      if (variant === "empty") f.factors.data!.totp = [];
      if (variant === "unverified") f.factors.data!.totp[0].status = "unverified";
      if (variant === "invalid") f.factors.data!.totp[0].id = "not-a-uuid";
      if (variant === "coercible") f.factors.data!.totp[0].id = { toString: () => factorId };
      if (variant === "absent" || variant === "error")
        await expectUnconfirmed(
          verifyAdmissionTotp(f.auth, f.before, code, factorId),
          f.auth,
          "factors",
        );
      else await expectDenied(verifyAdmissionTotp(f.auth, f.before, code, factorId), 403);
      expect(f.events).toEqual(["factors"]);
      expect(f.challenge).not.toHaveBeenCalled();
      expect(f.verify).not.toHaveBeenCalled();
    }
  });

  it("requires an accepted TOTP challenge with a literal canonical identifier", async () => {
    for (const variant of ["absent", "error", "other-type", "invalid", "coercible"] as const) {
      const f = await fixture();
      if (variant === "absent") f.challengeReply.data = null;
      if (variant === "error") f.challengeReply.error = new Error("Synthetic challenge rejection");
      if (variant === "other-type") f.challengeReply.data!.type = "phone";
      if (variant === "invalid") f.challengeReply.data!.id = "not-a-uuid";
      if (variant === "coercible") f.challengeReply.data!.id = { toString: () => challengeId };
      await expectUnconfirmed(
        verifyAdmissionTotp(f.auth, f.before, code, factorId),
        f.auth,
        "challenge",
      );
      expect(f.events).toEqual(["factors", "challenge"]);
      expect(f.verify).not.toHaveBeenCalled();
      expect(f.getSession).not.toHaveBeenCalled();
    }
  });

  it("stops a rejected code before refreshed identity lookup", async () => {
    const f = await fixture();
    f.verifyReply.error = new Error("Synthetic code rejection");
    await expectUnconfirmed(
      verifyAdmissionTotp(f.auth, f.before, code, factorId),
      f.auth,
      "verify",
    );
    expect(f.events).toEqual(["factors", "challenge", "verify"]);
    expect(f.verify).toHaveBeenCalledTimes(1);
    expect(f.getSession).not.toHaveBeenCalled();
  });

  it("requires refreshed signed/live AAL2 for the unchanged user and Auth session", async () => {
    for (const variant of [
      "aal1",
      "other-user",
      "other-session",
      "expired",
      "unconfirmed",
    ] as const) {
      const f = await fixture();
      if (variant === "aal1") f.afterClaims.aal = "aal1";
      if (variant === "other-user") {
        f.afterClaims.sub = targetId;
        f.afterUser.id = targetId;
      }
      if (variant === "other-session") f.afterClaims.session_id = targetId;
      if (variant === "expired") f.afterClaims.exp = now / 1000;
      if (variant === "unconfirmed") f.afterUser.email_confirmed_at = undefined;
      await expectUnconfirmed(
        verifyAdmissionTotp(f.auth, f.before, code, factorId),
        f.auth,
        "verify",
      );
      expect(f.events).toEqual(["factors", "challenge", "verify", "claims", "user"]);
      expect(f.verify).toHaveBeenCalledTimes(1);
    }
  });

  it.each([undefined, null, "", 7, {}, [], { toString: () => afterToken }])(
    "rejects missing or malformed acknowledged MFA tokens without storage fallback (%#)",
    async (value) => {
      const f = await fixture();
      f.verifyReply.data!.access_token = value;
      await expectUnconfirmed(
        verifyAdmissionTotp(f.auth, f.before, code, factorId),
        f.auth,
        "verify",
      );
      expect(f.events).toEqual(["factors", "challenge", "verify"]);
      expect(f.verify).toHaveBeenCalledExactlyOnceWith({ factorId, challengeId, code });
      for (const call of [f.getSession, f.getClaims, f.getUser])
        expect(call).not.toHaveBeenCalled();
    },
  );

  it("rejects an absent MFA acknowledgement even when SDK storage contains an AAL2 token", async () => {
    const f = await fixture();
    f.verifyReply.data = null;
    await expectUnconfirmed(
      verifyAdmissionTotp(f.auth, f.before, code, factorId),
      f.auth,
      "verify",
    );
    expect(f.events).toEqual(["factors", "challenge", "verify"]);
    for (const call of [f.getSession, f.getClaims, f.getUser]) expect(call).not.toHaveBeenCalled();
  });

  it("validates the acknowledged MFA token even when SDK storage is unavailable or changed", async () => {
    const f = await fixture();
    f.getSession.mockRejectedValueOnce(new Error("Synthetic storage race"));
    const identity = await verifyAdmissionTotp(f.auth, f.before, code, factorId);
    expect(identity.userId).toBe(userId);
    expect(f.events).toEqual(["factors", "challenge", "verify", "claims", "user"]);
    expect(f.getSession).not.toHaveBeenCalled();
    expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(afterToken);
    expect(f.getUser).toHaveBeenCalledExactlyOnceWith(afterToken);
    // The unrelated user in verifyReply is deliberately not used as authority.
  });

  it("does not retry an MFA or acknowledged-token identity call after a thrown/lost reply", async () => {
    for (const stage of ["factors", "challenge", "verify", "claims", "user"] as const) {
      const f = await fixture();
      const failure = new Error("Synthetic lost MFA or identity reply");
      const calls = [f.listFactors, f.challenge, f.verify, f.getClaims, f.getUser];
      const stages = ["factors", "challenge", "verify", "claims", "user"];
      const index = stages.indexOf(stage);
      calls[index].mockImplementationOnce(async () => {
        f.events.push(stage);
        throw failure;
      });
      if (stage === "claims" || stage === "user")
        await expectUnconfirmed(
          verifyAdmissionTotp(f.auth, f.before, code, factorId),
          f.auth,
          "verify",
        );
      else
        await expect(verifyAdmissionTotp(f.auth, f.before, code, factorId)).rejects.toBe(failure);
      expect(f.events).toEqual(stages.slice(0, index + 1));
      expect(f.getSession).not.toHaveBeenCalled();
      for (let i = 0; i < calls.length; i++)
        expect(calls[i]).toHaveBeenCalledTimes(i <= index ? 1 : 0);
    }
  });

  it("rejects non-step-up commands and malformed handle digests before MFA work", async () => {
    for (const noStepUp of [{ kind: "list" }, { kind: "logout" }] as const) {
      const f = await fixture();
      await expectDenied(
        verifySessionStepUp(f.auth, f.before, digest, noStepUp, code, factorId),
        400,
      );
      expect(f.events).toEqual([]);
    }
    for (const input of [
      undefined,
      null,
      "",
      "a".repeat(63),
      "a".repeat(65),
      "A".repeat(64),
      `${digest}\n`,
      { toString: () => digest },
    ]) {
      const f = await fixture();
      await expectDenied(
        verifySessionStepUp(f.auth, f.before, input as string, command, code, factorId),
        400,
      );
      expect(f.events).toEqual([]);
    }
  });

  it.each([command, { kind: "revoke_all" } as const])(
    "freezes the exact operation/target-bound proof for $kind",
    async (operation) => {
      const f = await fixture();
      const proof = await verifySessionStepUp(f.auth, f.before, digest, operation, code, factorId);
      expect(proof).toEqual({
        identity: { userId, authSessionId: sessionId, assurance: "aal2", expiresAt: now + 300_000 },
        handleDigest: digest,
        operation: operation.kind === "revoke" ? "sessions.revoke" : "sessions.revoke_all",
        target: operation.kind === "revoke" ? targetId : userId,
        challengeId,
        factorId,
      });
      expect(Object.isFrozen(proof)).toBe(true);
      expect(Object.isFrozen(proof.identity)).toBe(true);
      expect(() => consumeStepUpProof(proof)).not.toThrow();
      expect(() => consumeStepUpProof(proof)).toThrow(RequestDenied);
    },
  );

  it("rejects matching or tampered proof clones without consuming the original association", async () => {
    const f = await fixture();
    const proof = await verifySessionStepUp(f.auth, f.before, digest, command, code, factorId);
    const forged: StaffStepUpProof[] = [
      { ...proof },
      Object.freeze({ ...proof }),
      Object.freeze({ ...proof, target: userId }),
      Object.freeze({ ...proof, handleDigest: "b".repeat(64) }),
      Object.freeze({ ...proof, identity: Object.freeze({ ...proof.identity }) }),
    ];
    for (const clone of forged) expect(() => consumeStepUpProof(clone)).toThrow(RequestDenied);
    const events = [...f.events];
    expect(() => consumeStepUpProof(proof)).not.toThrow();
    expect(() => consumeStepUpProof(proof)).toThrow("This request could not be accepted.");
    expect(f.events).toEqual(events);
    // Consuming an in-process proof neither calls Auth nor commits a database operation.
  });

  it("consumes before the expiry recheck so an expired proof cannot be retried", async () => {
    const f = await fixture();
    const proof = await verifySessionStepUp(f.auth, f.before, digest, command, code, factorId);
    vi.mocked(Date.now).mockReturnValue(proof.identity.expiresAt);
    let caught: unknown;
    try {
      consumeStepUpProof(proof);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "RequestDenied", status: 401 });
    vi.mocked(Date.now).mockReturnValue(now);
    expect(() => consumeStepUpProof(proof)).toThrow(RequestDenied);
    try {
      consumeStepUpProof(proof);
    } catch (error) {
      expect(error).toMatchObject({ name: "RequestDenied", status: 403 });
    }
  });
});
