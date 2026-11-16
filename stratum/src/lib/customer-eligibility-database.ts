import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  customerEligibilityCommand,
  customerEligibilityReply,
  type CustomerEligibilityCommand,
} from "./customer-eligibility-contract";
import { consumeCustomerEligibilityStepUp, type CustomerEligibilityProof } from "./staff-mfa";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";
const authority = `SELECT current_user='stratum_customer_eligibility' AND session_user<>current_user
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
 'app_private.customer_eligibility_read(text,uuid,uuid,uuid)'::regprocedure,'app_private.customer_eligibility_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure)))) AS allowed`;
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  id: string,
  command?: CustomerEligibilityCommand,
  proof?: CustomerEligibilityProof,
) {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof))
    throw new Error("Invalid eligibility proof.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-customer-eligibility",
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
    await client.query("SET LOCAL ROLE stratum_customer_eligibility");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Eligibility authority unavailable.");
    requireVerifiedStaffIdentity(identity);
    const snapshot = await client.query<{ reply: unknown }>(
      "SELECT app_private.customer_eligibility_read($1::text,$2::uuid,$3::uuid,$4::uuid) AS reply",
      [handle, identity.userId, identity.authSessionId, id],
    );
    if (snapshot.rows.length !== 1) throw new Error("Eligibility evidence unavailable.");
    const before = customerEligibilityReply.parse(snapshot.rows[0].reply);
    if (before.state !== "eligibility" || before.id !== id)
      throw new Error("Eligibility read mismatch.");
    if (
      command &&
      (command.version !== before.version ||
        (command.kind === "review" && command.policyVersion !== before.currentPolicyVersion) ||
        (command.kind === "revoke" && (!before.record || before.record.revokedAt !== null)))
    )
      return { state: "denied" } as const;
    requireVerifiedStaffIdentity(identity);
    dispatched = Boolean(command);
    const result =
      command && proof
        ? await client.query<{ reply: unknown }>(
            "SELECT app_private.customer_eligibility_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS reply",
            [
              handle,
              identity.userId,
              identity.authSessionId,
              JSON.stringify(command),
              proof.challengeId,
              proof.factorId,
            ],
          )
        : snapshot;
    if (result.rows.length !== 1) throw new Error("Eligibility evidence unavailable.");
    const reply = customerEligibilityReply.parse(result.rows[0].reply);
    if (command) {
      if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.eligibility.id !== command.id ||
        reply.eligibility.version !== command.version + 1 ||
        reply.eligibility.email !== before.email ||
        !reply.eligibility.record ||
        (command.kind === "review" &&
          (!reply.eligibility.eligible ||
            reply.eligibility.record.revokedAt !== null ||
            reply.eligibility.record.reviewReference !== command.reviewReference ||
            reply.eligibility.record.policyVersion !== command.policyVersion ||
            Date.parse(reply.eligibility.record.expiresAt) !== Date.parse(command.expiresAt))) ||
        (command.kind === "revoke" &&
          (reply.eligibility.eligible ||
            reply.eligibility.record.revokedAt === null ||
            !before.record ||
            reply.eligibility.record.policyVersion !== before.record.policyVersion ||
            reply.eligibility.record.basis !== before.record.basis ||
            reply.eligibility.record.reviewReference !== before.record.reviewReference ||
            reply.eligibility.record.verifiedAt !== before.record.verifiedAt ||
            reply.eligibility.record.expiresAt !== before.record.expiresAt))
      )
        throw new Error("Eligibility receipt mismatch.");
    } else if (reply.state !== "eligibility" || reply.id !== id)
      throw new Error("Eligibility read mismatch.");
    requireVerifiedStaffIdentity(identity);
    committing = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") throw new Error("Eligibility commit unconfirmed.");
    if (!command) requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !committing &&
      ["22023", "22P02", "22007", "22008", "42501", "40001", "23505", "23514", "54000"].includes(
        code,
      )
    )
      return { state: "denied" } as const;
    return { state: command && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Reads exact confirmed native identity eligibility only after current admitted cofounder authority; no directory/account data. */
export function readCustomerEligibility(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  id: string,
) {
  return execute(config, identity, handle, id);
}
/** Consumes exact own proof, commits versioned review/revocation plus immutable history/audit; does not onboard the recipient. */
export function changeCustomerEligibility(
  config: StaffRuntimeConfiguration,
  proof: CustomerEligibilityProof,
  command: CustomerEligibilityCommand,
) {
  const parsed = customerEligibilityCommand.parse(command);
  consumeCustomerEligibilityStepUp(proof, parsed);
  return execute(config, proof.identity, proof.handleDigest, parsed.id, parsed, proof);
}
