import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  contentCommand,
  contentReadCommand,
  contentReply,
  type ContentCommand,
  type ContentReadCommand,
  type ContentRecord,
} from "./content-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeContentStepUp, type ContentStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_content' AND session_user<>current_user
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
     OR p.oid NOT IN('app_private.content_read(text,uuid,uuid,jsonb)'::regprocedure,
       'app_private.content_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure))))) AS allowed`;
const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.content_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
const changeSql = `WITH consumed AS MATERIALIZED (SELECT app_private.content_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
function parseReply(value: unknown) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 1048576)
    throw new Error("Content reply unavailable.");
  return contentReply.parse(JSON.parse(value));
}
function validateRead(reply: ReturnType<typeof parseReply>, read: ContentReadCommand) {
  if (read.kind === "list") {
    if (
      reply.state !== "listed" ||
      reply.portal !== read.portal ||
      reply.records.some((row) => read.afterId !== null && row.id <= read.afterId)
    )
      throw new Error("Content list purpose mismatch.");
    return;
  }
  if (reply.state !== read.kind) throw new Error("Content read purpose mismatch.");
  if (reply.state === "record") {
    if (
      reply.record &&
      (reply.record.id !== read.id || reply.record.fields.content.portal !== read.portal)
    )
      throw new Error("Wrong content record.");
  } else if (reply.state === "history") {
    if (
      reply.record.id !== read.id ||
      reply.record.fields.content.portal !== read.portal ||
      read.kind !== "history" ||
      reply.entries.some((row) => read.beforeVersion !== null && row.version >= read.beforeVersion)
    )
      throw new Error("Wrong content history.");
  } else if (reply.state === "version") {
    if (
      read.kind !== "version" ||
      reply.record.id !== read.id ||
      reply.record.fields.content.portal !== read.portal ||
      reply.entry.version !== read.version ||
      reply.entry.fields.content.portal !== read.portal
    )
      throw new Error("Wrong retained source.");
  }
}
/** Exact expected-version precondition; not a substitute for native locks or current actor permissions. */
export function contentCanChange(before: ContentRecord | null, command: ContentCommand): boolean {
  if (!before) return command.kind === "save" && command.version === 0;
  return (
    before.id === command.id &&
    before.fields.content.portal === command.portal &&
    before.version === command.version &&
    (command.kind !== "approve" || before.state === "draft") &&
    (command.kind !== "publish" || before.state === "approved") &&
    (command.kind !== "withdraw" || before.published)
  );
}
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  read: ContentReadCommand,
  command?: ContentCommand,
  proof?: ContentStepUpProof,
) {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof))
    throw new Error("Invalid content proof.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-content",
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
  const nativeRead = async (request: ContentReadCommand) => {
    requireVerifiedStaffIdentity(identity);
    const result = await client.query<{ reply: unknown }>(readSql, [
      handle,
      identity.userId,
      identity.authSessionId,
      JSON.stringify(request),
    ]);
    if (result.rows.length !== 1) throw new Error("Content read missing.");
    const reply = parseReply(result.rows[0].reply);
    validateRead(reply, request);
    return reply;
  };
  try {
    await client.connect();
    requireVerifiedStaffIdentity(identity);
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_content");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Content authority denied.");
    let reply = await nativeRead(read);
    if (command && proof) {
      if (reply.state !== "record" || !contentCanChange(reply.record, command))
        return { state: "denied" } as const;
      const before = reply.record;
      let expectedFields = command.kind === "save" ? command.fields : before?.fields;
      if (command.kind === "revert") {
        const source = await nativeRead({
          kind: "version",
          portal: command.portal,
          id: command.id,
          version: command.sourceVersion,
        });
        if (source.state !== "version" || source.record.version !== command.version)
          throw new Error("Retained content conflict.");
        expectedFields = {
          content: source.entry.fields.content,
          reviewReference: command.reviewReference,
        };
      }
      requireVerifiedStaffIdentity(identity);
      dispatched = true;
      const changed = await client.query<{ reply: unknown }>(changeSql, [
        handle,
        identity.userId,
        identity.authSessionId,
        JSON.stringify(command),
        proof.challengeId,
        proof.factorId,
      ]);
      if (changed.rows.length !== 1) throw new Error("Content receipt missing.");
      reply = parseReply(changed.rows[0].reply);
      const state =
        command.kind === "save" || command.kind === "revert"
          ? "draft"
          : command.kind === "approve"
            ? "approved"
            : command.kind === "publish"
              ? "published"
              : "withdrawn";
      if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.record.id !== command.id ||
        reply.record.version !== command.version + 1 ||
        reply.record.state !== state ||
        JSON.stringify(reply.record.fields) !== JSON.stringify(expectedFields) ||
        reply.record.published !==
          (command.kind === "publish"
            ? true
            : command.kind === "withdraw"
              ? false
              : (before?.published ?? false))
      )
        throw new Error("Exact content receipt mismatch.");
    }
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Content COMMIT unconfirmed.");
    if (!command) requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (
      !commitAttempted &&
      ["22023", "22P02", "22003", "42501", "40001", "23505", "23514", "54000"].includes(
        String(code),
      )
    )
      return { state: "denied" } as const;
    return { state: command && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Fixed explicit portal read under live/native admission. No mutation, cache delivery or provider fetch.
 * @returns Strict purpose-bound read/denied, with native same-record cursors and no automatic pagination.
 */
export function readContent(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  read: ContentReadCommand,
) {
  return execute(config, identity, handle, contentReadCommand.parse(read));
}
/** Consumes the exact one-use proof, locks/prereads native current/source fields and validates the receipt before COMMIT.
 * @returns Committed/denied/unknown. Invalid proof throws; unknown does not permit automatic mutation retry.
 */
export function changeContent(
  config: StaffRuntimeConfiguration,
  proof: ContentStepUpProof,
  command: ContentCommand,
) {
  const parsed = contentCommand.parse(command);
  consumeContentStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    proof.handleDigest,
    { kind: "record", portal: parsed.portal, id: parsed.id },
    parsed,
    proof,
  );
}
