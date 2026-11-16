import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { legalCommand, legalReply, type LegalCommand } from "./legal-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import {
  consumeLegalStepUp,
  consumeStaffLegalStepUp,
  type LegalStepUpProof,
  type StaffLegalStepUpProof,
} from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

type LegalAudience = "customer" | "staff";
const capabilities = {
  customer: {
    role: "stratum_legal",
    list: "app_private.legal_list(text,uuid,uuid)",
    change: "app_private.legal_change(text,uuid,uuid,jsonb,uuid,uuid)",
  },
  staff: {
    role: "stratum_staff_legal",
    list: "app_private.staff_legal_list(text,uuid,uuid)",
    change: "app_private.staff_legal_change(text,uuid,uuid,jsonb,uuid,uuid)",
  },
} as const;
const authority = `SELECT current_user=$1 AND session_user<>current_user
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
     OR p.oid NOT IN($2::regprocedure,$3::regprocedure))))) AS allowed`;

/** Fresh exact-audience restricted TLS transaction; no acceptance, provider work, pooling or retry.
 * @returns Validated evidence after acknowledged COMMIT; lost dispatched mutation/COMMIT stays unknown.
 */
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  statement: string,
  values: unknown[],
  mutation: boolean,
  audience: LegalAudience = "customer",
  command?: LegalCommand,
) {
  requireVerifiedStaffIdentity(identity);
  const url = new URL(config.databaseUrl),
    capability = capabilities[audience];
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-legal",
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
    await client.query(`SET LOCAL ROLE ${capability.role}`);
    const check = await client.query<{ allowed: boolean }>(authority, [
      capability.role,
      capability.list,
      capability.change,
    ]);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Legal authority denied.");
    requireVerifiedStaffIdentity(identity);
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(statement, values);
    if (result.rows.length !== 1) throw new Error("Invalid legal evidence.");
    const reply = legalReply.parse(result.rows[0].reply);
    if (mutation ? reply.state !== "committed" : reply.state !== "listed")
      throw new Error("Invalid legal reply.");
    if (
      reply.state === "committed" &&
      (!command ||
        reply.record.id !== command.id ||
        reply.record.version !== command.version + 1 ||
        reply.record.state !==
          (command.kind === "save"
            ? "draft"
            : command.kind === "approve"
              ? "approved"
              : "published") ||
        (command.kind === "publish" && (!reply.record.currentDocument || !reply.record.documentId)))
    )
      throw new Error("Wrong legal receipt.");
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") throw new Error("Legal commit unconfirmed.");
    requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : null;
    if (
      !commitAttempted &&
      ["22023", "42501", "40001", "23505", "23514", "54000"].includes(String(code))
    )
      return { state: "denied" } as const;
    return { state: mutation && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Fixed cofounder-only document catalogue read; no acceptance or customer identity rows. */
export function listLegalDocuments(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
) {
  return execute(
    config,
    identity,
    "SELECT app_private.legal_list($1::text,$2::uuid,$3::uuid) AS reply",
    [handleDigest, identity.userId, identity.authSessionId],
    false,
  );
}

/** Consumes exact own-TOTP legal proof; replacement never rewrites accepted document content. */
export function changeLegalDocument(
  config: StaffRuntimeConfiguration,
  proof: LegalStepUpProof,
  command: LegalCommand,
) {
  const parsed = legalCommand.parse(command);
  consumeLegalStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    "SELECT app_private.legal_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS reply",
    [
      proof.handleDigest,
      proof.identity.userId,
      proof.identity.authSessionId,
      JSON.stringify(parsed),
      proof.challengeId,
      proof.factorId,
    ],
    true,
    "customer",
    parsed,
  );
}

/** Fixed current-admitted cofounder staff-document catalogue; customer records/acceptance identities stay excluded. */
export function listStaffLegalDocuments(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
) {
  return execute(
    config,
    identity,
    "SELECT app_private.staff_legal_list($1::text,$2::uuid,$3::uuid) AS reply",
    [handleDigest, identity.userId, identity.authSessionId],
    false,
    "staff",
  );
}

/** Consumes exact staff-publication proof; replacing a document leaves old acceptance immutable and requires reacknowledgement. */
export function changeStaffLegalDocument(
  config: StaffRuntimeConfiguration,
  proof: StaffLegalStepUpProof,
  command: LegalCommand,
) {
  const parsed = legalCommand.parse(command);
  consumeStaffLegalStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    "SELECT app_private.staff_legal_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS reply",
    [
      proof.handleDigest,
      proof.identity.userId,
      proof.identity.authSessionId,
      JSON.stringify(parsed),
      proof.challengeId,
      proof.factorId,
    ],
    true,
    "staff",
    parsed,
  );
}
