import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import {
  staffPolicyCommand,
  staffPolicyReply,
  type StaffPolicyCommand,
} from "./staff-policy-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeStaffPolicyStepUp, type StaffPolicyStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_staff_policy' AND session_user<>current_user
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
     OR p.oid NOT IN('app_private.staff_policy_read(uuid,uuid)'::regprocedure,
       'app_private.staff_policy_accept(uuid,uuid,jsonb,uuid,uuid)'::regprocedure))))) AS allowed`;

/** Runs one fixed own-policy operation over verified TLS with exact-role ACL checks and no retries.
 * @returns Strict evidence after acknowledged COMMIT; a dispatched ambiguous write stays unknown.
 * @remarks No private handle, arbitrary SQL/function/table selection or admission authority.
 */
async function execute<T>(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  statement: string,
  values: unknown[],
  schema: z.ZodType<T>,
  mutation: boolean,
) {
  requireVerifiedStaffIdentity(identity);
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-staff-policy",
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
    await client.query("SET LOCAL ROLE stratum_staff_policy");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Own policy authority denied.");
    requireVerifiedStaffIdentity(identity);
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(statement, values);
    if (result.rows.length !== 1) throw new Error("Own policy evidence unavailable.");
    const reply = schema.parse(result.rows[0].reply);
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") throw new Error("Own policy commit unconfirmed.");
    requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !commitAttempted &&
      ["22023", "22P02", "42501", "40001", "23505", "23514", "54000"].includes(code)
    )
      return { state: "denied" } as const;
    return { state: mutation && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Reads only current reviewed staff documents and this verified identity's acceptance flags, never drafts/history of others. */
export function readOwnStaffPolicy(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
) {
  return execute(
    config,
    identity,
    "SELECT app_private.staff_policy_read($1::uuid,$2::uuid) AS reply",
    [identity.userId, identity.authSessionId],
    staffPolicyReply.refine((reply) => reply.state === "documents"),
    false,
  );
}

/** Consumes exact own-TOTP policy proof and writes immutable acknowledgements; no admitted session is created. */
export function acceptOwnStaffPolicy(
  config: StaffRuntimeConfiguration,
  proof: StaffPolicyStepUpProof,
  command: StaffPolicyCommand,
) {
  const parsed = staffPolicyCommand.parse(command);
  consumeStaffPolicyStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    "SELECT app_private.staff_policy_accept($1::uuid,$2::uuid,$3::jsonb,$4::uuid,$5::uuid) AS reply",
    [
      proof.identity.userId,
      proof.identity.authSessionId,
      JSON.stringify(parsed),
      proof.challengeId,
      proof.factorId,
    ],
    staffPolicyReply.refine(
      (reply) =>
        reply.state === "accepted" &&
        reply.termsId === parsed.termsId &&
        reply.privacyId === parsed.privacyId,
    ),
    true,
  );
}
