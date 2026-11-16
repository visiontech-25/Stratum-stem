import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  supportReadCommand,
  supportChangeCommand,
  supportReply,
  type SupportReadCommand,
  type SupportChangeCommand,
} from "./support-contract";
import { consumeSupportStepUp, type SupportStepUpProof } from "./staff-mfa";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";
const authority = `SELECT current_user='stratum_support' AND session_user<>current_user
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname NOT IN(session_user,current_user) AND pg_catalog.pg_has_role(session_user,oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE relowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc WHERE proowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_namespace n WHERE r.rolname IN(session_user,current_user)
 AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab') AND (pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE') OR n.nspname<>'app_private' AND pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE')))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
 AND ((c.relkind='S' AND pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE')) OR c.relkind IN('r','p','v','m','f') AND
 (pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a
 WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND pg_catalog.has_column_privilege(r.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')))))
 AND (SELECT count(*)=2 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
 WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
 AND (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') AND
 (n.nspname<>'app_private' OR NOT p.prosecdef OR p.proowner<>'stratum_migrator'::regrole OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[] OR p.oid NOT IN(
 'app_private.support_read(text,uuid,uuid,jsonb)'::regprocedure,'app_private.support_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure)))) AS allowed`;
const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.support_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
const changeSql = `WITH consumed AS MATERIALIZED (SELECT app_private.support_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
function parseReply(value: unknown) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 1048576)
    throw new Error("Support receipt unavailable.");
  return supportReply.parse(JSON.parse(value));
}
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  read: SupportReadCommand,
  command?: SupportChangeCommand,
  proof?: SupportStepUpProof,
) {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof))
    throw new Error("Invalid support proof.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-support",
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
    committing = false;
  try {
    await client.connect();
    requireVerifiedStaffIdentity(identity);
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_support");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Support authority unavailable.");
    requireVerifiedStaffIdentity(identity);
    const result = await client.query<{ reply: unknown }>(readSql, [
      handle,
      identity.userId,
      identity.authSessionId,
      JSON.stringify(read),
    ]);
    if (result.rows.length !== 1) throw new Error("Support read unavailable.");
    const before = parseReply(result.rows[0].reply);
    if (
      read.kind === "queue"
        ? before.state !== "queue" ||
          before.status !== read.status ||
          before.entries.some((row) => row.id === read.after)
        : before.state !== "thread" ||
          before.id !== read.id ||
          before.entries.some((row) => row.id === read.after)
    )
      throw new Error("Support read mismatch.");
    let reply = before;
    if (command && proof) {
      if (
        before.state !== "thread" ||
        before.redactedAt !== null ||
        before.version !== command.version ||
        before.id !== command.id
      )
        return { state: "denied" } as const;
      requireVerifiedStaffIdentity(identity);
      dispatched = true;
      const mutation = await client.query<{ reply: unknown }>(changeSql, [
        handle,
        identity.userId,
        identity.authSessionId,
        JSON.stringify(command),
        proof.challengeId,
        proof.factorId,
      ]);
      if (mutation.rows.length !== 1) throw new Error("Support receipt unavailable.");
      reply = parseReply(mutation.rows[0].reply);
      if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.record.id !== command.id ||
        reply.record.version !== command.version + 1 ||
        reply.record.category !== before.category ||
        reply.record.createdAt !== before.createdAt ||
        Date.parse(reply.record.updatedAt) < Date.parse(before.updatedAt) ||
        reply.event.version !== reply.record.version ||
        reply.event.kind !== command.kind ||
        reply.event.status !== reply.record.status ||
        (command.kind === "status" &&
          (reply.record.status !== command.status ||
            reply.record.assignedTo !== before.assignedTo ||
            reply.event.text !== null)) ||
        (command.kind === "assign" &&
          (reply.record.assignedTo !== command.assignedTo ||
            reply.record.status !== before.status ||
            reply.event.text !== null)) ||
        (command.kind === "reply" &&
          (reply.event.text !== command.text ||
            reply.record.status !== before.status ||
            reply.record.assignedTo !== before.assignedTo))
      )
        throw new Error("Support receipt mismatch.");
    }
    requireVerifiedStaffIdentity(identity);
    committing = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Support commit unconfirmed.");
    if (!command) requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !committing &&
      ["22023", "22P02", "42501", "40001", "23505", "23514", "54000"].includes(code)
    )
      return { state: "denied" } as const;
    return { state: command && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Fixed bounded permission-filtered queue/thread; no contact or generic table authority. */
export function readSupport(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command: SupportReadCommand,
) {
  return execute(config, identity, handle, supportReadCommand.parse(command));
}
/** Consumes one exact own proof; locked previous state and purpose-specific receipt are checked before acknowledged COMMIT. No retry. */
export function changeSupport(
  config: StaffRuntimeConfiguration,
  proof: SupportStepUpProof,
  command: SupportChangeCommand,
) {
  const parsed = supportChangeCommand.parse(command);
  consumeSupportStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    proof.handleDigest,
    { kind: "thread", id: parsed.id, after: null },
    parsed,
    proof,
  );
}
