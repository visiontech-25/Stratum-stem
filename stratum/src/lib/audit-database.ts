import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { auditRequest, auditReply, type AuditRequest, type AuditReply } from "./audit-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_audit' AND session_user<>current_user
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
 AND (SELECT count(*)=1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR
     (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') AND (n.nspname<>'app_private' OR NOT p.prosecdef
     OR p.proowner<>'stratum_migrator'::regrole OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
     OR p.oid<>'app_private.audit_read(text,uuid,uuid,jsonb)'::regprocedure)))) AS allowed`;
const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.audit_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=CASE WHEN $4::jsonb->>'kind'='visits' THEN 131072 ELSE 65536 END
   THEN data::text ELSE NULL END AS reply FROM consumed`;

/** One explicit native audit read, under live cofounder authority, exact ACL inventory and verified TLS.
 * @param config Dedicated reviewed configuration; no generic database/table access.
 * @param identity Signed/live request-bound AAL2 identity, rechecked before and after COMMIT.
 * @param handleDigest SHA-256 private session handle.
 * @param command Finite event purpose/cursor or fixed customer/storage overview selector.
 * @returns Strict listed/overview/denied projection matching that selector. No mutation, raw details, automatic retry or export.
 */
export async function readAudit(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
  command: AuditRequest,
): Promise<AuditReply> {
  requireVerifiedStaffIdentity(identity);
  const parsed = auditRequest.parse(command);
  if (!/^[a-f0-9]{64}$/.test(handleDigest)) throw new Error("Invalid audit session.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-audit-read",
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
  try {
    await client.connect();
    requireVerifiedStaffIdentity(identity);
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_audit");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Audit authority denied.");
    requireVerifiedStaffIdentity(identity);
    const read = await client.query<{ reply: unknown }>(readSql, [
      handleDigest,
      identity.userId,
      identity.authSessionId,
      JSON.stringify(parsed),
    ]);
    const value = read.rows[0]?.reply;
    const maximumBytes = "kind" in parsed && parsed.kind === "visits" ? 131072 : 65536;
    if (
      read.rows.length !== 1 ||
      typeof value !== "string" ||
      Buffer.byteLength(value, "utf8") > maximumBytes
    )
      throw new Error("Audit evidence unavailable.");
    const reply = auditReply.parse(JSON.parse(value));
    if ("kind" in parsed) {
      if (
        reply.state !== parsed.kind &&
        !(parsed.kind === "visits" && reply.state === "visits_unavailable")
      )
        throw new Error("Audit selection mismatch.");
      if (parsed.kind === "visits" && reply.state === "visits" && reply.days > parsed.days)
        throw new Error("Visit window mismatch.");
    } else if (
      reply.state !== "listed" ||
      reply.purpose !== parsed.purpose ||
      (parsed.before &&
        reply.events.some(
          (row) =>
            row.recordedAt > parsed.before!.recordedAt ||
            (row.recordedAt === parsed.before!.recordedAt && row.id >= parsed.before!.id),
        ))
    )
      throw new Error("Audit purpose/cursor mismatch.");
    requireVerifiedStaffIdentity(identity);
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Audit read unconfirmed.");
    requireVerifiedStaffIdentity(identity);
    return reply;
  } catch {
    return { state: "denied" };
  } finally {
    await client.end().catch(() => undefined);
  }
}
