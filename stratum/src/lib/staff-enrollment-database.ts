import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import { staffEnrollmentCommand, staffEnrollmentReply } from "./staff-enrollment-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_staff_enrollment' AND session_user<>current_user
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit
   AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolcanlogin AND NOT rolinherit
   AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname NOT IN(session_user,current_user) AND pg_catalog.pg_has_role(session_user,oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE relowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc WHERE proowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_namespace n
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND (pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE') OR (n.nspname<>'app_private' AND pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE'))))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND ((c.relkind='S' AND pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE'))
   OR (c.relkind IN('r','p','v','m','f') AND (pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
     AND pg_catalog.has_column_privilege(r.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES'))))))
 AND (SELECT count(*)=2 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR
     (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') AND (n.nspname<>'app_private' OR NOT p.prosecdef
     OR p.proowner<>'stratum_migrator'::regrole OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
     OR p.oid NOT IN('app_private.staff_enrollment_read(uuid,uuid)'::regprocedure,
       'app_private.staff_enrollment_change(uuid,uuid,jsonb)'::regprocedure))))) AS allowed`;
type Command = z.infer<typeof staffEnrollmentCommand>;
type Reply = z.infer<typeof staffEnrollmentReply>;

async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  command?: Command,
): Promise<Reply> {
  requireVerifiedStaffIdentity(identity, false);
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-staff-enrollment",
    ssl: {
      ca: config.databaseCa,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) => checkServerIdentity(config.databaseHostname, cert),
    },
    sslnegotiation: "postgres",
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  client.on("error", () => undefined);
  let dispatched = false,
    commitAttempted = false;
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_staff_enrollment");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Enrollment authority denied.");
    requireVerifiedStaffIdentity(identity, false);
    dispatched = true;
    const result = command
      ? await client.query<{ reply: unknown }>(
          "SELECT app_private.staff_enrollment_change($1::uuid,$2::uuid,$3::jsonb) AS reply",
          [identity.userId, identity.authSessionId, JSON.stringify(command)],
        )
      : await client.query<{ reply: unknown }>(
          "SELECT app_private.staff_enrollment_read($1::uuid,$2::uuid) AS reply",
          [identity.userId, identity.authSessionId],
        );
    if (result.rows.length !== 1) throw new Error("Enrollment evidence unavailable.");
    const reply = staffEnrollmentReply.parse(result.rows[0].reply);
    if (
      (command &&
        (reply.state !== "enrollment" ||
          reply.id !== command.id ||
          reply.version !== command.version + 1 ||
          (command.kind === "attach" && reply.factorId !== command.factorId) ||
          ((command.kind === "bind" || command.kind === "finish") &&
            reply.challengeId !== command.challengeId))) ||
      (!command && reply.state !== "eligible" && reply.state !== "enrollment")
    )
      throw new Error("Enrollment receipt mismatch.");
    requireVerifiedStaffIdentity(identity, false);
    commitAttempted = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") throw new Error("Enrollment commit unconfirmed.");
    requireVerifiedStaffIdentity(identity, false);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !commitAttempted &&
      ["22023", "22P02", "42501", "40001", "23505", "23514", "54000"].includes(code)
    )
      return { state: "denied" };
    return { state: command && dispatched ? "unknown" : "denied" };
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Reads this signed identity's native initial-enrollment evidence at AAL1/AAL2; never exposes a TOTP secret or other identities.
 * @returns A strict receipt or denial; no Auth mutation, admission or automatic reconciliation occurs.
 */
export function readStaffEnrollment(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
): Promise<Reply> {
  return execute(config, identity);
}

/** Applies one strict server-selected native transition after exact-role TLS/ACL checks, never retrying a write.
 * @param command Initial reserve/attachment/challenge/settlement only; no reset, deletion or reassignment is supported.
 * @returns Matching evidence only after acknowledged COMMIT, or denied/unknown without provider authority.
 */
export function changeStaffEnrollment(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  command: Command,
): Promise<Reply> {
  return execute(config, identity, staffEnrollmentCommand.parse(command));
}
