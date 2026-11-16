import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { contactCommand, contactReply, type ContactCommand } from "./contact-settings-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeContactStepUp, type ContactStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_settings' AND session_user<>current_user
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit
   AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolcanlogin AND NOT rolinherit
   AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname NOT IN(session_user,current_user)
   AND pg_catalog.pg_has_role(session_user,oid,'MEMBER'))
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
     OR p.oid NOT IN('app_private.settings_read(text,uuid,uuid)'::regprocedure,
       'app_private.settings_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure))))) AS allowed`;
const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.settings_read($1::text,$2::uuid,$3::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=32768 THEN data::text ELSE NULL END AS reply FROM consumed`;
const changeSql = `WITH consumed AS MATERIALIZED (SELECT app_private.settings_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=32768 THEN data::text ELSE NULL END AS reply FROM consumed`;
function parseReply(value: unknown) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 32768)
    throw new Error("Settings evidence unavailable.");
  return contactReply.parse(JSON.parse(value));
}
// The native preread holds the shared staff lock and singleton row lock until receipt validation and COMMIT.
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command?: ContactCommand,
  proof?: ContactStepUpProof,
) {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof))
    throw new Error("Invalid contact proof.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-contact-settings",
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
    requireVerifiedStaffIdentity(identity);
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_settings");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Settings authority denied.");
    requireVerifiedStaffIdentity(identity);
    const read = await client.query<{ reply: unknown }>(readSql, [
      handle,
      identity.userId,
      identity.authSessionId,
    ]);
    if (read.rows.length !== 1) throw new Error("Settings read unavailable.");
    const before = parseReply(read.rows[0].reply);
    if (before.state !== "read") throw new Error("Settings purpose mismatch.");
    let reply = before as ReturnType<typeof parseReply>;
    if (command && proof) {
      const current = before.record;
      if (
        current
          ? current.version !== command.version
          : command.kind !== "save" || command.version !== 0
      )
        return { state: "denied" } as const;
      const expectedState =
        command.kind === "save"
          ? "draft"
          : command.kind === "approve"
            ? "approved"
            : command.kind === "publish"
              ? "published"
              : "withdrawn";
      if (
        (command.kind === "approve" && current?.state !== "draft") ||
        (command.kind === "publish" && current?.state !== "approved") ||
        (command.kind === "withdraw" && !current?.published)
      )
        return { state: "denied" } as const;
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
      if (changed.rows.length !== 1) throw new Error("Settings receipt unavailable.");
      reply = parseReply(changed.rows[0].reply);
      if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.record.version !== command.version + 1 ||
        reply.record.state !== expectedState ||
        JSON.stringify(reply.record.fields) !==
          JSON.stringify(command.kind === "save" ? command.fields : current?.fields) ||
        reply.record.published !==
          (command.kind === "publish"
            ? true
            : command.kind === "withdraw"
              ? false
              : (current?.published ?? false))
      )
        throw new Error("Exact settings receipt mismatch.");
    }
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Settings commit unconfirmed.");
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
/** Explicit native current contact read under current section/session authority.
 * @param config Dedicated reviewed TLS configuration.
 * @param identity Request-bound signed/live AAL2 identity.
 * @param handleDigest Private SHA-256 session handle.
 * @returns Strict read/denied; null record means no authored draft, never fabricated defaults.
 */
export function readContactSettings(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
) {
  return execute(config, identity, handleDigest);
}
/** Consumes the exact one-use proof, verifies prior content and strict receipt before acknowledged COMMIT.
 * @param config Dedicated reviewed configuration, not proof of hosting isolation.
 * @param proof Fresh own exact-command proof.
 * @param command Fixed expected-version contact mutation.
 * @returns Committed/denied/unknown; invalid proof throws. No automatic retry or cache-refresh assertion.
 */
export function changeContactSettings(
  config: StaffRuntimeConfiguration,
  proof: ContactStepUpProof,
  command: ContactCommand,
) {
  const parsed = contactCommand.parse(command);
  consumeContactStepUp(proof, parsed);
  return execute(config, proof.identity, proof.handleDigest, parsed, proof);
}
