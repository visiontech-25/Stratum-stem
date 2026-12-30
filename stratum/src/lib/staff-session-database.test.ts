import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JwtPayload, User } from "@supabase/supabase-js";
import type { ClientConfig } from "pg";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import type { StaffAuthRequest } from "./staff-auth-request";
import { RequestDenied } from "./request-security";
import { verifyStaffIdentity } from "./staff-live-identity";
import { verifySessionStepUp, type StaffStepUpProof } from "./staff-mfa";
import { UUID } from "./staff-identifiers";
import type { StaffSessionCommand } from "./staff-session-contract";
import {
  admitPrivateStaffSession,
  privateHandleDigest,
  recordPrivateStaffStepUp,
  runPrivateStaffSessionOperation,
  StaffDatabaseUnavailable,
} from "./staff-session-database";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

vi.mock("server-only", () => ({}));
const seams = vi.hoisted(() => ({
  client: vi.fn<(configuration: ClientConfig) => object>(),
  tls: vi.fn<typeof checkServerIdentity>(),
}));
vi.mock("pg", () => ({
  Client: class {
    constructor(configuration: ClientConfig) {
      return seams.client(configuration);
    }
  },
}));
vi.mock("node:tls", () => ({ checkServerIdentity: seams.tls }));

// Execution deferred. SDK replies, PostgreSQL and TLS are synthetic; identity/proof
// object association, one-use consumption, digest, binding and projection stay real.
// No signature/live identity, hosted MFA, SQL/ACL/RLS, real COMMIT/durability,
// certificate validation, provider revocation or network destruction is established.
const now = 1_900_000_000_000;
const userId = "10000000-0000-4000-8000-000000000001";
const authSessionId = "20000000-0000-4000-8000-000000000002";
const factorId = "30000000-0000-4000-8000-000000000003";
const challengeId = "40000000-0000-4000-8000-000000000004";
const privateSessionId = "50000000-0000-4000-8000-000000000005";
const targetId = "60000000-0000-4000-8000-000000000006";
const handle = "a".repeat(43);
const configuration: StaffRuntimeConfiguration = {
  state: "enabled",
  appOrigin: "https://staff.example.invalid",
  supabaseUrl: "https://auth.example.invalid",
  publishableKey: "synthetic-publishable-only",
  csrfSecret: "c".repeat(43),
  databaseUrl:
    "postgresql://runtime%2Dlogin:synthetic%2Dpassword@db.example.invalid:6543/private_test",
  databaseHostname: "db.example.invalid",
  databaseCa: "synthetic CA, not a certificate",
  rateLimitUrl: "https://synthetic.upstash.io",
  rateLimitToken: "synthetic-rate-token-only",
  secureCookies: true,
};
const sql = {
  admission: "SELECT * FROM app_private.admit_staff_session($1::text,$2::uuid,$3::uuid)",
  record:
    "SELECT app_private.record_staff_step_up($1::text,$2::uuid,$3::uuid,$4::text,$5::text,'security',$6::uuid,$7::uuid)",
  begin:
    "SELECT app_private.begin_staff_operation($1::text,$2::uuid,$3::uuid,$4::text,$5::text,'security',$6::uuid)",
  list: "SELECT app_private.staff_list_sessions() AS projection",
  logout: "SELECT app_private.staff_logout()",
  revoke: "SELECT app_private.staff_revoke_session($1::uuid)",
  revokeAll: "SELECT app_private.staff_revoke_all_sessions()",
};
const admission = () => ({
  session_id: privateSessionId,
  absolute_expires_at: new Date(now + 60_000),
});
const projection = () => ({
  current_session_id: privateSessionId,
  sessions: [
    {
      id: privateSessionId,
      created_at: new Date(now - 60_000).toISOString(),
      last_seen_at: new Date(now - 1_000).toISOString(),
      absolute_expires_at: new Date(now + 60_000).toISOString(),
      revoked_at: null,
      is_current: true,
      state: "active",
    },
  ],
  more_available: false,
});

function driver() {
  const events: string[] = [];
  const reply: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> = async (
    text,
  ) => {
    events.push(text);
    if (text.startsWith("\nSELECT current_user")) return { rows: [{ allowed: true }] };
    if (text === sql.admission) return { rows: [admission()] };
    if (text === sql.list) return { rows: [{ projection: projection() }] };
    return { rows: [] };
  };
  const client = {
    connect: vi.fn(async () => {
      events.push("connect");
    }),
    query: vi.fn<(text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>>(reply),
    end: vi.fn(async () => {
      events.push("end");
    }),
    on: vi.fn<(event: string, listener: (error: Error) => void) => undefined>(() => undefined),
  };
  seams.client.mockReturnValueOnce(client);
  return { ...client, events, reply };
}

async function identityFixture(assurance: "aal1" | "aal2" = "aal2") {
  const claims: JwtPayload = {
    iss: `${configuration.supabaseUrl}/auth/v1`,
    aud: "authenticated",
    role: "authenticated",
    sub: userId,
    session_id: authSessionId,
    aal: assurance,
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
  const sdk = {
    getSession: vi.fn(async () => ({
      data: { session: { access_token: "synthetic-user-token" } },
      error: null,
    })),
    getClaims: vi.fn<(token: string) => Promise<{ data: { claims: JwtPayload }; error: null }>>(
      async () => ({ data: { claims }, error: null }),
    ),
    getUser: vi.fn<(token: string) => Promise<{ data: { user: User }; error: null }>>(async () => ({
      data: { user },
      error: null,
    })),
    mfa: {
      listFactors: vi.fn(async () => ({
        data: { totp: [{ id: factorId, status: "verified" }] },
        error: null,
      })),
      challenge: vi.fn<
        (input: {
          factorId: string;
        }) => Promise<{ data: { id: string; type: string }; error: null }>
      >(async () => ({ data: { id: challengeId, type: "totp" }, error: null })),
      verify: vi.fn<
        (input: {
          factorId: string;
          challengeId: string;
          code: string;
        }) => Promise<{ data: { access_token: string }; error: null }>
      >(async () => ({ data: { access_token: "synthetic-user-token" }, error: null })),
    },
  };
  const auth = {
    configuration,
    client: { auth: sdk },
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
    request: new Request("https://staff.example.invalid/auth/admit"),
    requireUsable: vi.fn(),
  } as unknown as StaffAuthRequest;
  const identity = await verifyStaffIdentity(auth);
  return { identity, auth, sdk };
}

async function proofFixture(
  command: StaffSessionCommand = { kind: "revoke", sessionId: targetId },
) {
  const f = await identityFixture();
  const proof = await verifySessionStepUp(
    f.auth,
    f.identity,
    privateHandleDigest(handle),
    command,
    "012345",
    factorId,
  );
  return { ...f, proof };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function denied(operation: Promise<unknown>, status: number) {
  await expect(operation).rejects.toMatchObject({ name: "RequestDenied", status });
}
async function unavailable(operation: Promise<unknown>) {
  await expect(operation).rejects.toMatchObject({
    name: "StaffDatabaseUnavailable",
    message: "The protected operation could not be completed. No success is confirmed.",
  });
}
const operations = [
  {
    name: "admission",
    start: async () => admitPrivateStaffSession(configuration, (await identityFixture()).identity),
    action: sql.admission,
  },
  {
    name: "step-up recording",
    start: async () => recordPrivateStaffStepUp(configuration, (await proofFixture()).proof),
    action: sql.record,
  },
  {
    name: "session operation",
    start: async () =>
      runPrivateStaffSessionOperation(configuration, (await identityFixture()).identity, handle, {
        kind: "logout",
      }),
    action: sql.logout,
  },
];

beforeEach(() => {
  seams.client.mockReset();
  seams.tls.mockReset();
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("private database orchestration (synthetic driver/TLS/SDK; NOT RUN)", () => {
  it("rejects copied, expired and AAL1 identities before constructing a Client", async () => {
    const f = await identityFixture();
    const aal1 = (await identityFixture("aal1")).identity;
    for (const identity of [{ ...f.identity }, aal1]) {
      await denied(admitPrivateStaffSession(configuration, identity), 401);
      await denied(
        runPrivateStaffSessionOperation(configuration, identity, handle, { kind: "list" }),
        401,
      );
    }
    vi.mocked(Date.now).mockReturnValue(f.identity.expiresAt);
    await denied(admitPrivateStaffSession(configuration, f.identity), 401);
    await denied(
      runPrivateStaffSessionOperation(configuration, f.identity, handle, { kind: "logout" }),
      401,
    );
    expect(seams.client).not.toHaveBeenCalled();
  });

  it("rejects malformed handles and operation bindings before connecting", async () => {
    const { identity } = await identityFixture();
    for (const invalid of [
      "",
      "a".repeat(42),
      "a".repeat(44),
      `${"a".repeat(42)}!`,
      `${handle}\n`,
    ]) {
      await denied(
        runPrivateStaffSessionOperation(configuration, identity, invalid, { kind: "list" }),
        401,
      );
    }
    for (const command of [
      { kind: "caller_sql" },
      { kind: "revoke", sessionId: "invalid" },
    ] as unknown as StaffSessionCommand[]) {
      await expect(
        runPrivateStaffSessionOperation(configuration, identity, handle, command),
      ).rejects.toThrow("Invalid session operation binding.");
    }
    expect(seams.client).not.toHaveBeenCalled();
  });

  it("rejects unassociated proof objects and clones without consuming the original", async () => {
    const { proof } = await proofFixture();
    await denied(recordPrivateStaffStepUp(configuration, {} as StaffStepUpProof), 403);
    await denied(recordPrivateStaffStepUp(configuration, { ...proof }), 403);
    expect(seams.client).not.toHaveBeenCalled();
    const d = driver();
    await recordPrivateStaffStepUp(configuration, proof);
    expect(d.query).toHaveBeenCalledWith(sql.record, [
      privateHandleDigest(handle),
      userId,
      authSessionId,
      "sessions.revoke",
      targetId,
      challengeId,
      factorId,
    ]);
    await denied(recordPrivateStaffStepUp(configuration, proof), 403);
    expect(seams.client).toHaveBeenCalledTimes(1);
  });

  it("consumes an expired proof before rejecting its associated identity", async () => {
    const { proof } = await proofFixture();
    vi.mocked(Date.now).mockReturnValue(proof.identity.expiresAt);
    await denied(recordPrivateStaffStepUp(configuration, proof), 401);
    vi.mocked(Date.now).mockReturnValue(now);
    await denied(recordPrivateStaffStepUp(configuration, proof), 403);
    expect(seams.client).not.toHaveBeenCalled();
  });

  it("does not restore a proof after connection failure", async () => {
    const { proof } = await proofFixture();
    const d = driver();
    d.connect.mockRejectedValueOnce(new Error("synthetic connection failure"));
    await unavailable(recordPrivateStaffStepUp(configuration, proof));
    await denied(recordPrivateStaffStepUp(configuration, proof), 403);
    expect(d.end).toHaveBeenCalledTimes(1);
    expect(seams.client).toHaveBeenCalledTimes(1);
  });

  it("constructs a restricted explicit TLS Client and delegates configured-host checking", async () => {
    const d = driver();
    const { identity, sdk } = await identityFixture();
    sdk.getSession.mockClear();
    sdk.getClaims.mockClear();
    sdk.getUser.mockClear();
    await runPrivateStaffSessionOperation(configuration, identity, handle, { kind: "logout" });
    const config = seams.client.mock.calls[0][0];
    expect(config).toEqual({
      host: "db.example.invalid",
      port: 6543,
      database: "private_test",
      user: "runtime-login",
      password: "synthetic-password",
      application_name: "stratum-private-session",
      options: "",
      ssl: {
        ca: configuration.databaseCa,
        rejectUnauthorized: true,
        checkServerIdentity: expect.any(Function),
      },
      sslnegotiation: "postgres",
      connectionTimeoutMillis: 5000,
      statement_timeout: 5000,
      query_timeout: 6000,
      lock_timeout: 2000,
      idle_in_transaction_session_timeout: 5000,
    });
    const ssl = config.ssl;
    if (!ssl || typeof ssl !== "object" || !ssl.checkServerIdentity)
      throw new Error("Expected explicit TLS options.");
    const certificate = {} as PeerCertificate;
    const tlsError = new Error("synthetic hostname mismatch");
    seams.tls.mockReturnValueOnce(tlsError);
    expect(ssl.checkServerIdentity("caller-selected.example.invalid", certificate)).toBe(tlsError);
    expect(seams.tls).toHaveBeenCalledExactlyOnceWith(configuration.databaseHostname, certificate);
    expect(checkServerIdentity).toBe(seams.tls);
    expect(d.events.slice(0, 3)).toEqual(["connect", "BEGIN", "SET LOCAL ROLE stratum_admin"]);
    expect(sdk.getSession).not.toHaveBeenCalled();
    expect(sdk.getClaims).not.toHaveBeenCalled();
    expect(sdk.getUser).not.toHaveBeenCalled();
    expect(sdk.mfa.verify).not.toHaveBeenCalled();
  });

  it("retains catalog authority restrictions and exactly seven fixed signatures", async () => {
    const d = driver();
    await operations[2].start();
    const [catalog, parameters] = d.query.mock.calls[2];
    expect(parameters).toBeUndefined();
    for (const clause of [
      "current_user = 'stratum_admin' AND session_user <> current_user",
      "NOT r.rolcanlogin",
      "NOT r.rolinherit AND NOT r.rolsuper AND NOT r.rolcreatedb",
      "NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls",
      "pg_catalog.pg_has_role",
      "n.nspowner",
      "c.relowner",
      "p.proowner",
      "has_schema_privilege",
      "n.nspname = 'app_private' OR pg_catalog.has_schema_privilege(caller.oid,n.oid,'USAGE')",
      "n.nspname <> 'app_private' AND pg_catalog.has_schema_privilege(caller.oid,n.oid,'USAGE')",
      "has_sequence_privilege",
      "has_table_privilege",
      "has_column_privilege",
      "count(*) = 7",
      "EXECUTE WITH GRANT OPTION",
      "NOT p.prosecdef",
      "p.proowner <> 'stratum_migrator'::regrole",
      "ARRAY['search_path=pg_catalog']::text[]",
    ])
      expect(catalog).toContain(clause);
    expect(catalog.match(/'app_private\.[^']+'::regprocedure/g)).toEqual([
      "'app_private.admit_staff_session(text,uuid,uuid)'::regprocedure",
      "'app_private.record_staff_step_up(text,uuid,uuid,text,text,text,uuid,uuid)'::regprocedure",
      "'app_private.begin_staff_operation(text,uuid,uuid,text,text,text,uuid)'::regprocedure",
      "'app_private.staff_list_sessions()'::regprocedure",
      "'app_private.staff_logout()'::regprocedure",
      "'app_private.staff_revoke_session(uuid)'::regprocedure",
      "'app_private.staff_revoke_all_sessions()'::regprocedure",
    ]);
  });

  it.each([
    { label: "missing", rows: [] },
    { label: "false", rows: [{ allowed: false }] },
    { label: "string true", rows: [{ allowed: "true" }] },
    { label: "missing allowed", rows: [{}] },
    { label: "duplicate", rows: [{ allowed: true }, { allowed: true }] },
  ])("rejects $label authority rows before protected SQL", async ({ rows }) => {
    const d = driver();
    d.query.mockImplementation(async (text, values) =>
      text.startsWith("\nSELECT current_user") ? { rows } : d.reply(text, values),
    );
    await unavailable(operations[2].start());
    expect(d.query.mock.calls.map(([text]) => text)).toHaveLength(3);
    expect(d.end).toHaveBeenCalledTimes(1);
  });

  it.each(["one_private_handle_per_auth_session", "unrelated_unique_index"])(
    "only identifies a previous admission on the matching constraint: %s",
    async (constraint) => {
      const d = driver();
      d.query.mockImplementation(async (text, values) => {
        if (text === sql.admission)
          throw Object.assign(new Error("private driver detail"), { code: "23505", constraint });
        return d.reply(text, values);
      });
      const pending = admitPrivateStaffSession(configuration, (await identityFixture()).identity);
      if (constraint === "one_private_handle_per_auth_session") await denied(pending, 409);
      else await unavailable(pending);
      expect(d.query).not.toHaveBeenCalledWith("COMMIT");
      expect(d.end).toHaveBeenCalledTimes(1);
    },
  );

  it("does not infer a previous admission from a failed commit", async () => {
    const d = driver();
    d.query.mockImplementation(async (text, values) => {
      if (text === "COMMIT")
        throw Object.assign(new Error("unknown outcome"), {
          code: "23505",
          constraint: "one_private_handle_per_auth_session",
        });
      return d.reply(text, values);
    });
    await unavailable(admitPrivateStaffSession(configuration, (await identityFixture()).identity));
    expect(d.end).toHaveBeenCalledTimes(1);
  });

  it("returns a fresh opaque handle while sending only its digest and associated IDs to admission", async () => {
    const d = driver();
    const { identity } = await identityFixture();
    const result = await admitPrivateStaffSession(configuration, identity);
    expect(result).toEqual({
      handle: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      sessionId: privateSessionId,
      expiresAt: new Date(now + 60_000),
    });
    expect(d.query).toHaveBeenCalledWith(sql.admission, [
      privateHandleDigest(result.handle),
      userId,
      authSessionId,
    ]);
    expect(JSON.stringify(d.query.mock.calls)).not.toContain(result.handle);
    expect(d.events.slice(-2)).toEqual(["COMMIT", "end"]);
  });

  it.each([
    { label: "missing", rows: [] },
    { label: "duplicate", rows: [admission(), admission()] },
    { label: "invalid ID", rows: [{ ...admission(), session_id: "invalid" }] },
    {
      label: "serialized Date",
      rows: [{ ...admission(), absolute_expires_at: new Date(now + 60_000).toISOString() }],
    },
    {
      label: "nonfinite Date",
      rows: [{ ...admission(), absolute_expires_at: new Date(Number.NaN) }],
    },
    { label: "expired Date", rows: [{ ...admission(), absolute_expires_at: new Date(now) }] },
  ])("rejects $label admission before COMMIT", async ({ rows }) => {
    const d = driver();
    d.query.mockImplementation(async (text, values) =>
      text === sql.admission ? { rows } : d.reply(text, values),
    );
    await unavailable(operations[0].start());
    expect(d.query).not.toHaveBeenCalledWith("COMMIT");
    expect(d.end).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      command: { kind: "list" },
      operation: "sessions.list",
      target: userId,
      text: sql.list,
      values: undefined,
    },
    {
      command: { kind: "logout" },
      operation: "sessions.logout",
      target: userId,
      text: sql.logout,
      values: undefined,
    },
    {
      command: { kind: "revoke", sessionId: targetId },
      operation: "sessions.revoke",
      target: targetId,
      text: sql.revoke,
      values: [targetId],
    },
    {
      command: { kind: "revoke_all" },
      operation: "sessions.revoke_all",
      target: userId,
      text: sql.revokeAll,
      values: undefined,
    },
  ] as {
    command: StaffSessionCommand;
    operation: string;
    target: string;
    text: string;
    values?: unknown[];
  }[])(
    "binds $operation and invokes only its fixed command",
    async ({ command, operation, target, text, values }) => {
      const d = driver();
      const { identity } = await identityFixture();
      const result = await runPrivateStaffSessionOperation(
        configuration,
        identity,
        handle,
        command,
      );
      const [bindingSql, parameters] = d.query.mock.calls[3];
      expect(bindingSql).toBe(sql.begin);
      expect(parameters).toEqual([
        privateHandleDigest(handle),
        userId,
        authSessionId,
        operation,
        target,
        expect.stringMatching(UUID),
      ]);
      expect(d.query.mock.calls[4]).toEqual(values ? [text, values] : [text]);
      expect(d.query.mock.calls.slice(5)).toEqual([["COMMIT"]]);
      expect(result).toEqual(command.kind === "list" ? projection() : null);
      expect(d.end).toHaveBeenCalledTimes(1);
    },
  );

  it("records global step-up with the real frozen proof's exact binding before commit", async () => {
    const { proof } = await proofFixture({ kind: "revoke_all" });
    expect(Object.isFrozen(proof)).toBe(true);
    const d = driver();
    await recordPrivateStaffStepUp(configuration, proof);
    expect(d.query.mock.calls.slice(3)).toEqual([
      [
        sql.record,
        [
          privateHandleDigest(handle),
          userId,
          authSessionId,
          "sessions.revoke_all",
          userId,
          challengeId,
          factorId,
        ],
      ],
      ["COMMIT"],
    ]);
    expect(d.events.at(-1)).toBe("end");
  });

  it.each([
    { label: "missing row", rows: [] },
    { label: "duplicate rows", rows: [{ projection: projection() }, { projection: projection() }] },
    {
      label: "sensitive field",
      rows: [{ projection: { ...projection(), access_token: "synthetic-only" } }],
    },
    { label: "malformed projection", rows: [{ projection: null }] },
  ])("rejects $label list results before COMMIT", async ({ rows }) => {
    const d = driver();
    d.query.mockImplementation(async (text, values) =>
      text === sql.list ? { rows } : d.reply(text, values),
    );
    await unavailable(
      runPrivateStaffSessionOperation(configuration, (await identityFixture()).identity, handle, {
        kind: "list",
      }),
    );
    expect(d.query).not.toHaveBeenCalledWith("COMMIT");
    expect(d.end).toHaveBeenCalledTimes(1);
  });

  it.each(["connect", "BEGIN", "SET LOCAL ROLE stratum_admin", "authority"])(
    "closes after %s setup failure and never starts protected SQL",
    async (stage) => {
      const d = driver();
      if (stage === "connect")
        d.connect.mockRejectedValueOnce(new Error("synthetic setup failure"));
      else
        d.query.mockImplementation(async (text, values) => {
          if (text === stage || (stage === "authority" && text.startsWith("\nSELECT current_user")))
            throw new Error("synthetic setup failure");
          return d.reply(text, values);
        });
      await unavailable(operations[2].start());
      expect(d.query.mock.calls.some(([text]) => text === sql.begin)).toBe(false);
      expect(d.end).toHaveBeenCalledTimes(1);
    },
  );

  it("closes and denies when receipt binding fails before the handler", async () => {
    const d = driver();
    d.query.mockImplementation(async (text, values) => {
      if (text === sql.begin) throw new Error("synthetic binding failure");
      return d.reply(text, values);
    });
    await unavailable(operations[2].start());
    expect(d.query).not.toHaveBeenCalledWith(sql.logout);
    expect(d.query).not.toHaveBeenCalledWith("COMMIT");
    expect(d.end).toHaveBeenCalledTimes(1);
  });

  describe.each(operations)("$name completion boundaries", ({ start, action }) => {
    it.each(["handler", "COMMIT"])(
      "replaces %s failure, awaits close and does not retry",
      async (stage) => {
        const d = driver();
        const close = deferred<void>();
        const closing = deferred<void>();
        d.end.mockImplementation(async () => {
          closing.resolve();
          await close.promise;
        });
        d.query.mockImplementation(async (text, values) => {
          if (text === (stage === "handler" ? action : "COMMIT"))
            throw new Error("synthetic driver detail must not escape");
          return d.reply(text, values);
        });
        let settled = false;
        const pending = start();
        void pending.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await closing.promise;
        expect(settled).toBe(false);
        close.resolve();
        await unavailable(pending);
        expect(
          d.query.mock.calls.filter(([text]) => text === (stage === "handler" ? action : "COMMIT")),
        ).toHaveLength(1);
        expect(d.end).toHaveBeenCalledTimes(1);
      },
    );

    it("waits for COMMIT and then for the close attempt before returning", async () => {
      const d = driver();
      const commit = deferred<{ rows: unknown[] }>();
      const committing = deferred<void>();
      const close = deferred<void>();
      const closing = deferred<void>();
      d.query.mockImplementation(async (text, values) => {
        if (text === "COMMIT") {
          committing.resolve();
          return commit.promise;
        }
        return d.reply(text, values);
      });
      d.end.mockImplementation(async () => {
        closing.resolve();
        await close.promise;
      });
      let settled = false;
      const pending = start();
      void pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await committing.promise;
      expect(settled).toBe(false);
      expect(d.end).not.toHaveBeenCalled();
      commit.resolve({ rows: [] });
      await closing.promise;
      expect(settled).toBe(false);
      close.resolve();
      await pending;
      expect(settled).toBe(true);
      expect(d.end).toHaveBeenCalledTimes(1);
    });

    it("swallows rejected close attempts after commit without proving network destruction", async () => {
      const d = driver();
      d.end.mockRejectedValueOnce(new Error("synthetic close failure"));
      await start();
      expect(d.query).toHaveBeenCalledWith("COMMIT");
      expect(d.end).toHaveBeenCalledTimes(1);
    });
  });

  it("awaits setup cleanup even when the close attempt rejects", async () => {
    const d = driver();
    const close = deferred<void>();
    const closing = deferred<void>();
    d.connect.mockRejectedValueOnce(new Error("synthetic unavailable driver"));
    d.end.mockImplementation(async () => {
      closing.resolve();
      await close.promise;
    });
    const pending = operations[2].start();
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await closing.promise;
    expect(settled).toBe(false);
    close.reject(new Error("synthetic failed cleanup"));
    await unavailable(pending);
    expect(d.end).toHaveBeenCalledTimes(1);
  });

  it("uses a separate Client/transaction for each operation rather than pooling", async () => {
    const first = driver();
    const second = driver();
    const { identity } = await identityFixture();
    await runPrivateStaffSessionOperation(configuration, identity, handle, { kind: "list" });
    await runPrivateStaffSessionOperation(configuration, identity, handle, { kind: "logout" });
    expect(seams.client).toHaveBeenCalledTimes(2);
    for (const d of [first, second]) {
      expect(d.connect).toHaveBeenCalledTimes(1);
      expect(d.end).toHaveBeenCalledTimes(1);
      expect(d.query).toHaveBeenCalledWith("BEGIN");
      expect(d.query).toHaveBeenCalledWith("COMMIT");
    }
  });

  it("keeps overlapping commands on separate Clients while one COMMIT and close remain pending", async () => {
    const first = driver();
    const second = driver();
    const { identity } = await identityFixture();
    const otherHandle = "b".repeat(43);
    const commit = deferred<{ rows: unknown[] }>();
    const committing = deferred<void>();
    const close = deferred<void>();
    const closing = deferred<void>();
    first.query.mockImplementation(async (text, values) => {
      if (text === "COMMIT") {
        committing.resolve();
        return commit.promise;
      }
      return first.reply(text, values);
    });
    first.end.mockImplementation(async () => {
      closing.resolve();
      await close.promise;
    });
    let firstSettled = false;
    const pending = runPrivateStaffSessionOperation(configuration, identity, handle, {
      kind: "revoke",
      sessionId: targetId,
    });
    void pending.then(
      () => {
        firstSettled = true;
      },
      () => {
        firstSettled = true;
      },
    );
    await committing.promise;
    const result = await runPrivateStaffSessionOperation(configuration, identity, otherHandle, {
      kind: "list",
    });
    expect(result).toEqual(projection());
    expect(firstSettled).toBe(false);
    expect(first.end).not.toHaveBeenCalled();
    expect(second.end).toHaveBeenCalledTimes(1);
    const firstBinding = first.query.mock.calls[3][1];
    const secondBinding = second.query.mock.calls[3][1];
    expect(firstBinding).toEqual([
      privateHandleDigest(handle),
      userId,
      authSessionId,
      "sessions.revoke",
      targetId,
      expect.stringMatching(UUID),
    ]);
    expect(secondBinding).toEqual([
      privateHandleDigest(otherHandle),
      userId,
      authSessionId,
      "sessions.list",
      userId,
      expect.stringMatching(UUID),
    ]);
    expect(firstBinding?.[5]).not.toBe(secondBinding?.[5]);
    expect(first.query).not.toHaveBeenCalledWith(sql.list);
    expect(second.query).not.toHaveBeenCalledWith(sql.revoke, [targetId]);
    commit.resolve({ rows: [] });
    await closing.promise;
    expect(firstSettled).toBe(false);
    expect(second.end).toHaveBeenCalledTimes(1);
    close.resolve();
    await expect(pending).resolves.toBeNull();
    expect(first.end).toHaveBeenCalledTimes(1);
    expect(seams.client).toHaveBeenCalledTimes(2);
    // Separate synthetic Clients and waits define isolation of local orchestration,
    // not PostgreSQL locks, transaction isolation, actual COMMIT or socket shutdown.
  });

  it.each(["connect", "handler", "COMMIT"] as const)(
    "does not block another request on delayed cleanup after an overlapping %s failure",
    async (stage) => {
      const first = driver();
      const second = driver();
      const { identity } = await identityFixture();
      const close = deferred<void>();
      const closing = deferred<void>();
      first.end.mockImplementation(async () => {
        closing.resolve();
        await close.promise;
      });
      if (stage === "connect")
        first.connect.mockRejectedValueOnce(new Error("synthetic overlapping setup failure"));
      else
        first.query.mockImplementation(async (text, values) => {
          if (text === (stage === "handler" ? sql.logout : "COMMIT"))
            throw new Error("synthetic overlapping operation failure");
          return first.reply(text, values);
        });
      let firstSettled = false;
      const pending = runPrivateStaffSessionOperation(configuration, identity, handle, {
        kind: "logout",
      });
      void pending.then(
        () => {
          firstSettled = true;
        },
        () => {
          firstSettled = true;
        },
      );
      await closing.promise;
      await expect(
        runPrivateStaffSessionOperation(configuration, identity, "b".repeat(43), { kind: "list" }),
      ).resolves.toEqual(projection());
      expect(firstSettled).toBe(false);
      expect(second.query.mock.calls.slice(3).map(([text]) => text)).toEqual([
        sql.begin,
        sql.list,
        "COMMIT",
      ]);
      expect(second.end).toHaveBeenCalledTimes(1);
      expect(first.query).not.toHaveBeenCalledWith(sql.list);
      close.reject(new Error("synthetic overlapping close failure"));
      await unavailable(pending);
      expect(first.end).toHaveBeenCalledTimes(1);
      expect(seams.client).toHaveBeenCalledTimes(2);
      if (stage !== "COMMIT") expect(first.query).not.toHaveBeenCalledWith("COMMIT");
      else expect(first.query.mock.calls.filter(([text]) => text === "COMMIT")).toHaveLength(1);
    },
  );

  it("consumes one proof before a competing recording can construct another Client", async () => {
    const { proof } = await proofFixture();
    const d = driver();
    const connected = deferred<void>();
    const connecting = deferred<void>();
    d.connect.mockImplementation(async () => {
      connecting.resolve();
      await connected.promise;
    });
    const winner = recordPrivateStaffStepUp(configuration, proof);
    await connecting.promise;
    await denied(recordPrivateStaffStepUp(configuration, proof), 403);
    expect(seams.client).toHaveBeenCalledTimes(1);
    expect(d.query).not.toHaveBeenCalled();
    connected.resolve();
    await winner;
    expect(d.query.mock.calls.slice(3)).toEqual([
      [
        sql.record,
        [
          privateHandleDigest(handle),
          userId,
          authSessionId,
          "sessions.revoke",
          targetId,
          challengeId,
          factorId,
        ],
      ],
      ["COMMIT"],
    ]);
    expect(d.end).toHaveBeenCalledTimes(1);
    await denied(recordPrivateStaffStepUp(configuration, proof), 403);
    expect(seams.client).toHaveBeenCalledTimes(1);
    // This is exact-object in-process consumption, not distributed proof replay,
    // hosted MFA challenge consumption or database concurrency evidence.
  });

  describe.each(operations)("$name setup settlement gates", ({ start, action }) => {
    it.each([
      { stage: "connect", queryCount: 0 },
      { stage: "BEGIN", queryCount: 1 },
      { stage: "SET LOCAL ROLE stratum_admin", queryCount: 2 },
      { stage: "authority", queryCount: 3 },
    ])(
      "awaits $stage before protected SQL or connection cleanup",
      async ({ stage, queryCount }) => {
        const d = driver();
        const gate = deferred<void>();
        if (stage === "connect")
          d.connect.mockImplementation(async () => {
            d.events.push("connect-pending");
            await gate.promise;
            d.events.push("connect-settled");
          });
        else
          d.query.mockImplementation(async (text, values) => {
            if (
              text === stage ||
              (stage === "authority" && text.startsWith("\nSELECT current_user"))
            ) {
              d.events.push("setup-pending");
              await gate.promise;
              d.events.push("setup-settled");
            }
            return d.reply(text, values);
          });
        let settled = false;
        const pending = start();
        void pending.then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        try {
          await vi.waitFor(() =>
            expect(d.events).toContain(stage === "connect" ? "connect-pending" : "setup-pending"),
          );
          expect(settled).toBe(false);
          expect(d.connect).toHaveBeenCalledTimes(1);
          expect(d.query).toHaveBeenCalledTimes(queryCount);
          expect(d.query.mock.calls.some(([text]) => Object.values(sql).includes(text))).toBe(
            false,
          );
          expect(d.query).not.toHaveBeenCalledWith("COMMIT");
          expect(d.end).not.toHaveBeenCalled();
        } finally {
          gate.resolve();
        }
        await pending;
        expect(settled).toBe(true);
        expect(d.query.mock.calls.filter(([text]) => text === action)).toHaveLength(1);
        expect(d.query.mock.calls.filter(([text]) => text === "COMMIT")).toHaveLength(1);
        expect(d.end).toHaveBeenCalledTimes(1);
        expect(d.events.slice(-2)).toEqual(["COMMIT", "end"]);
        expect(seams.client).toHaveBeenCalledTimes(1);
        // Synthetic setup waits do not establish TLS, role authority or real transaction isolation.
      },
    );
  });

  it.each(["BEGIN", "SET LOCAL ROLE stratum_admin", "authority", "record", "COMMIT"] as const)(
    "retains proof consumption through %s failure and pending rejected close",
    async (stage) => {
      const { proof } = await proofFixture();
      const d = driver();
      const close = deferred<void>();
      d.end.mockImplementation(async () => {
        d.events.push("close-pending");
        await close.promise;
        throw new Error("synthetic close detail must not escape");
      });
      d.query.mockImplementation(async (text, values) => {
        if (
          text === stage ||
          (stage === "record" && text === sql.record) ||
          (stage === "authority" && text.startsWith("\nSELECT current_user"))
        ) {
          d.events.push("recording-denied");
          throw new Error("synthetic recording detail must not escape");
        }
        return d.reply(text, values);
      });
      let settled = false;
      const pending = recordPrivateStaffStepUp(configuration, proof);
      void pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      try {
        await vi.waitFor(() => expect(d.events).toContain("close-pending"));
        expect(settled).toBe(false);
        expect(d.events).toContain("recording-denied");
        await denied(recordPrivateStaffStepUp(configuration, proof), 403);
        expect(seams.client).toHaveBeenCalledTimes(1);
        expect(d.end).toHaveBeenCalledTimes(1);
        expect(d.query.mock.calls.filter(([text]) => text === sql.record)).toHaveLength(
          stage === "record" || stage === "COMMIT" ? 1 : 0,
        );
        expect(d.query.mock.calls.filter(([text]) => text === "COMMIT")).toHaveLength(
          stage === "COMMIT" ? 1 : 0,
        );
      } finally {
        close.resolve();
      }
      await unavailable(pending);
      await denied(recordPrivateStaffStepUp(configuration, proof), 403);
      expect(seams.client).toHaveBeenCalledTimes(1);
      expect(d.end).toHaveBeenCalledTimes(1);
      // Lost recording/COMMIT outcomes are not rollback evidence or permission to restore/retry proof.
    },
  );

  it("does not log driver details or attach them to the generic error", async () => {
    const logs = [
      vi.spyOn(console, "error").mockImplementation(() => undefined),
      vi.spyOn(console, "warn").mockImplementation(() => undefined),
      vi.spyOn(console, "log").mockImplementation(() => undefined),
    ];
    const d = driver();
    const detail = new Error("synthetic secret/SQL/provider detail, not real data");
    d.connect.mockRejectedValueOnce(detail);
    const error = await operations[2].start().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(StaffDatabaseUnavailable);
    expect(error).not.toBe(detail);
    expect(error).not.toHaveProperty("cause");
    expect(d.on).toHaveBeenCalledWith("error", expect.any(Function));
    d.on.mock.calls[0][1](detail);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
    expect(error).not.toBeInstanceOf(RequestDenied);
  });
});
