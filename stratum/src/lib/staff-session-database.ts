import "server-only";

import { randomBytes, randomUUID, createHash } from "node:crypto";
import { checkServerIdentity } from "node:tls";
import { Client } from "pg";
import { RequestDenied } from "./request-security";
import { UUID } from "./staff-identity-validation";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeStepUpProof, type StaffStepUpProof } from "./staff-mfa";
import {
  sessionOperationBinding,
  staffSessionProjection,
  type StaffSessionCommand,
} from "./staff-session-contract";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

export class StaffDatabaseUnavailable extends Error {
  constructor() {
    super("The protected operation could not be completed. No success is confirmed.");
    this.name = "StaffDatabaseUnavailable";
  }
}

export function privateHandleDigest(handle: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(handle)) throw new RequestDenied(401);
  return createHash("sha256").update(handle).digest("hex");
}

// Catalog-only checks. Runtime never reads private/Auth rows directly. These checks
// complement, not replace, operator ACL review and actual process isolation evidence.
// PostgreSQL requires schema USAGE as well as function EXECUTE. Managed Auth helpers
// can retain PUBLIC EXECUTE while remaining inaccessible to this runtime; the schema
// check above independently rejects any Auth USAGE. Private function checks stay exact.
const authorityCheck = `
SELECT current_user = 'stratum_admin' AND session_user <> current_user
  AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = session_user
    AND r.rolcanlogin AND NOT r.rolinherit AND NOT r.rolsuper AND NOT r.rolcreatedb
    AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls)
  AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname = current_user
    AND NOT r.rolcanlogin AND NOT r.rolinherit AND NOT r.rolsuper AND NOT r.rolcreatedb
    AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls)
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname NOT IN (session_user, 'stratum_admin')
    AND pg_catalog.pg_has_role(session_user, r.oid, 'MEMBER'))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspowner IN (session_user::regrole, current_user::regrole))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relowner IN (session_user::regrole, current_user::regrole))
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p WHERE p.proowner IN (session_user::regrole, current_user::regrole))
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles caller CROSS JOIN pg_catalog.pg_namespace n
    WHERE caller.rolname IN (session_user, current_user) AND n.nspname IN ('app_private','auth','stratum_test_lab')
      AND (pg_catalog.has_schema_privilege(caller.oid,n.oid,'CREATE')
        OR (n.nspname <> 'app_private' AND pg_catalog.has_schema_privilege(caller.oid,n.oid,'USAGE'))))
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles caller CROSS JOIN pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE caller.rolname IN (session_user, current_user) AND n.nspname IN ('app_private','auth','stratum_test_lab')
      AND ((c.relkind = 'S' AND pg_catalog.has_sequence_privilege(caller.oid,c.oid,'USAGE,SELECT,UPDATE'))
        OR (c.relkind IN ('r','p','v','m','f') AND
          (pg_catalog.has_table_privilege(caller.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
              AND pg_catalog.has_column_privilege(caller.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES'))))))
  AND (SELECT count(*) = 7 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles caller CROSS JOIN pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE caller.rolname IN (session_user, current_user) AND n.nspname IN ('app_private','auth','stratum_test_lab')
      AND (pg_catalog.has_function_privilege(caller.oid,p.oid,'EXECUTE WITH GRANT OPTION')
        OR (pg_catalog.has_function_privilege(caller.oid,p.oid,'EXECUTE')
          AND (n.nspname = 'app_private' OR pg_catalog.has_schema_privilege(caller.oid,n.oid,'USAGE')) AND
          (n.nspname <> 'app_private' OR NOT p.prosecdef OR p.proowner <> 'stratum_migrator'::regrole
            OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[] OR p.oid NOT IN (
              'app_private.admit_staff_session(text,uuid,uuid)'::regprocedure,
              'app_private.record_staff_step_up(text,uuid,uuid,text,text,text,uuid,uuid)'::regprocedure,
              'app_private.begin_staff_operation(text,uuid,uuid,text,text,text,uuid)'::regprocedure,
              'app_private.staff_list_sessions()'::regprocedure,
              'app_private.staff_logout()'::regprocedure,
              'app_private.staff_revoke_session(uuid)'::regprocedure,
              'app_private.staff_revoke_all_sessions()'::regprocedure))))) AS allowed`;

async function connect(configuration: StaffRuntimeConfiguration): Promise<Client> {
  const url = new URL(configuration.databaseUrl);
  const client = new Client({
    host: configuration.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    application_name: "stratum-private-session",
    options: "",
    ssl: {
      ca: configuration.databaseCa,
      rejectUnauthorized: true,
      checkServerIdentity: (_hostname, certificate) =>
        checkServerIdentity(configuration.databaseHostname, certificate),
    },
    sslnegotiation: "postgres",
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  // Never log driver errors: they can contain SQL values, hostnames or credentials.
  client.on("error", () => undefined);
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_admin");
    const checked = await client.query<{ allowed: boolean }>(authorityCheck);
    if (checked.rows.length !== 1 || checked.rows[0].allowed !== true)
      throw new StaffDatabaseUnavailable();
    return client;
  } catch {
    await client.end().catch(() => undefined);
    throw new StaffDatabaseUnavailable();
  }
}

async function close(client: Client) {
  // Destroy rather than reuse connections with transaction/backend-bound authority.
  await client.end().catch(() => undefined);
}

class SignInAlreadyUsed extends RequestDenied {}

/** Issues a handle only after commit. A confirmed duplicate sign-in returns a 409
 * denial; all other database failures have an unknown outcome for the caller.
 */
export async function admitPrivateStaffSession(
  configuration: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
) {
  requireVerifiedStaffIdentity(identity);
  const handle = randomBytes(32).toString("base64url");
  const client = await connect(configuration);
  try {
    // Connection, role and catalog waits cannot extend the verified identity.
    requireVerifiedStaffIdentity(identity);
    const result = await client
      .query<{ session_id: string; absolute_expires_at: Date }>(
        "SELECT * FROM app_private.admit_staff_session($1::text,$2::uuid,$3::uuid)",
        [privateHandleDigest(handle), identity.userId, identity.authSessionId],
      )
      .catch((error: unknown) => {
        // This Auth session already issued a handle. Never mint a replacement or
        // classify an unrelated SQL/COMMIT failure as a safe restart.
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "23505" &&
          "constraint" in error &&
          error.constraint === "one_private_handle_per_auth_session"
        )
          throw new SignInAlreadyUsed(409);
        throw error;
      });
    const admission = result.rows[0];
    if (
      result.rows.length !== 1 ||
      typeof admission.session_id !== "string" ||
      !UUID.test(admission.session_id) ||
      !(admission.absolute_expires_at instanceof Date) ||
      !Number.isFinite(admission.absolute_expires_at.getTime()) ||
      admission.absolute_expires_at.getTime() <= Date.now()
    )
      throw new StaffDatabaseUnavailable();
    requireVerifiedStaffIdentity(identity);
    await client.query("COMMIT");
    return { handle, sessionId: admission.session_id, expiresAt: admission.absolute_expires_at };
  } catch (error) {
    if (error instanceof SignInAlreadyUsed) throw error;
    throw new StaffDatabaseUnavailable();
  } finally {
    await close(client);
  }
}

/** Its own short transaction, only after Auth network calls have completed. */
export async function recordPrivateStaffStepUp(
  configuration: StaffRuntimeConfiguration,
  proof: StaffStepUpProof,
) {
  consumeStepUpProof(proof);
  const client = await connect(configuration);
  try {
    // Consumption stays one-use even when setup outlives the proof's identity.
    requireVerifiedStaffIdentity(proof.identity);
    await client.query(
      "SELECT app_private.record_staff_step_up($1::text,$2::uuid,$3::uuid,$4::text,$5::text,'security',$6::uuid,$7::uuid)",
      [
        proof.handleDigest,
        proof.identity.userId,
        proof.identity.authSessionId,
        proof.operation,
        proof.target,
        proof.challengeId,
        proof.factorId,
      ],
    );
    requireVerifiedStaffIdentity(proof.identity);
    await client.query("COMMIT");
  } catch {
    throw new StaffDatabaseUnavailable();
  } finally {
    await close(client);
  }
}

/** Validates current private page admission without persisting render-time activity or audit.
 * @param handle Host-only private handle; bound natively to the exact verified user and Auth session.
 * @returns Nothing, only after the fixed sessions.list contract and ROLLBACK are acknowledged.
 * @throws {StaffDatabaseUnavailable} If authority, reply, identity freshness or rollback is unconfirmed.
 * @remarks Reuses the exact seven-function role. Session history is validated then discarded, never returned.
 * Provider work must finish first; the connection is fresh and destroyed, never pooled or committed.
 * @example await validatePrivateStaffPageAdmission(configuration, identity, handle)
 */
export async function validatePrivateStaffPageAdmission(
  configuration: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
): Promise<void> {
  requireVerifiedStaffIdentity(identity);
  const digest = privateHandleDigest(handle);
  const binding = sessionOperationBinding({ kind: "list" }, identity.userId);
  const client = await connect(configuration);
  try {
    requireVerifiedStaffIdentity(identity);
    await client.query(
      "SELECT app_private.begin_staff_operation($1::text,$2::uuid,$3::uuid,$4::text,$5::text,'security',$6::uuid)",
      [
        digest,
        identity.userId,
        identity.authSessionId,
        binding.operation,
        binding.target,
        randomUUID(),
      ],
    );
    requireVerifiedStaffIdentity(identity);
    const result = await client.query<{ projection: unknown }>(
      "SELECT app_private.staff_list_sessions() AS projection",
    );
    if (result.rows.length !== 1) throw new StaffDatabaseUnavailable();
    staffSessionProjection.parse(result.rows[0].projection);
    requireVerifiedStaffIdentity(identity);
    // The binder/list write activity, context and audit. Page rendering must persist none of them.
    const rollback = await client.query("ROLLBACK");
    if (rollback.command !== "ROLLBACK") throw new StaffDatabaseUnavailable();
    requireVerifiedStaffIdentity(identity);
  } catch {
    throw new StaffDatabaseUnavailable();
  } finally {
    await close(client);
  }
  requireVerifiedStaffIdentity(identity);
}

/** No caller SQL, general dispatcher, provider calls, helper grants or second finish. */
export async function runPrivateStaffSessionOperation(
  configuration: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command: StaffSessionCommand,
) {
  requireVerifiedStaffIdentity(identity);
  const digest = privateHandleDigest(handle);
  const binding = sessionOperationBinding(command, identity.userId);
  const client = await connect(configuration);
  try {
    requireVerifiedStaffIdentity(identity);
    await client.query(
      "SELECT app_private.begin_staff_operation($1::text,$2::uuid,$3::uuid,$4::text,$5::text,'security',$6::uuid)",
      [
        digest,
        identity.userId,
        identity.authSessionId,
        binding.operation,
        binding.target,
        randomUUID(),
      ],
    );
    // Receipt setup may wait too; check before dispatching the protected command.
    requireVerifiedStaffIdentity(identity);
    let projection = null;
    switch (command.kind) {
      case "list": {
        const result = await client.query<{ projection: unknown }>(
          "SELECT app_private.staff_list_sessions() AS projection",
        );
        if (result.rows.length !== 1) throw new StaffDatabaseUnavailable();
        projection = staffSessionProjection.parse(result.rows[0].projection);
        break;
      }
      case "logout":
        await client.query("SELECT app_private.staff_logout()");
        break;
      case "revoke":
        await client.query("SELECT app_private.staff_revoke_session($1::uuid)", [
          command.sessionId,
        ]);
        break;
      case "revoke_all":
        await client.query("SELECT app_private.staff_revoke_all_sessions()");
        break;
      default:
        throw new RequestDenied(400);
    }
    requireVerifiedStaffIdentity(identity);
    await client.query("COMMIT");
    // After COMMIT, retain the mutation outcome even if closing outlives the token.
    // The HTTP read/admission paths separately check freshness before publication.
    return projection;
  } catch {
    throw new StaffDatabaseUnavailable();
  } finally {
    await close(client);
  }
}
