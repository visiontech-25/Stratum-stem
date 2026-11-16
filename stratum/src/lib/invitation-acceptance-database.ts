import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  invitationAcceptanceCommand,
  invitationAcceptanceReply,
  type InvitationAcceptanceCommand,
} from "./invitation-acceptance-contract";
import { consumeInvitationAcceptanceStepUp, type InvitationAcceptanceProof } from "./staff-mfa";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";
const authority = `SELECT current_user='stratum_invitation_acceptance' AND session_user<>current_user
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
 'app_private.invitation_acceptance_read(uuid,uuid,uuid,text)'::regprocedure,'app_private.invitation_acceptance_change(uuid,uuid,jsonb,uuid,uuid)'::regprocedure)))) AS allowed`;
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  id: string,
  digest: string,
  command?: InvitationAcceptanceCommand,
  proof?: InvitationAcceptanceProof,
) {
  requireVerifiedStaffIdentity(identity, Boolean(command));
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("Invalid invitation digest.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-invitation-acceptance",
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
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_invitation_acceptance");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Acceptance authority unavailable.");
    requireVerifiedStaffIdentity(identity, Boolean(command));
    // The same transaction locks and verifies proposed scope before any activation or COMMIT.
    const reviewed = await client.query<{ reply: unknown }>(
      "SELECT app_private.invitation_acceptance_read($1::uuid,$2::uuid,$3::uuid,$4::text) AS reply",
      [identity.userId, identity.authSessionId, id, digest],
    );
    if (reviewed.rows.length !== 1) throw new Error("Acceptance review unavailable.");
    const review = invitationAcceptanceReply.parse(reviewed.rows[0].reply);
    if (review.state !== "review" || review.id !== id)
      throw new Error("Acceptance review mismatch.");
    if (!command) {
      requireVerifiedStaffIdentity(identity, false);
      const commit = await client.query("COMMIT");
      if (commit.command !== "COMMIT") throw new Error("Acceptance read unconfirmed.");
      requireVerifiedStaffIdentity(identity, false);
      return review;
    }
    if (
      !proof ||
      command.version !== review.version ||
      !review.documents.some(
        (item) =>
          item.kind === "terms" &&
          item.id === command.termsId &&
          item.digest === command.termsDigest,
      ) ||
      !review.documents.some(
        (item) =>
          item.kind === "privacy" &&
          item.id === command.privacyId &&
          item.digest === command.privacyDigest,
      )
    )
      return { state: "denied" } as const;
    requireVerifiedStaffIdentity(identity, true);
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(
      "SELECT app_private.invitation_acceptance_change($1::uuid,$2::uuid,$3::jsonb,$4::uuid,$5::uuid) AS reply",
      [
        identity.userId,
        identity.authSessionId,
        JSON.stringify(command),
        proof.challengeId,
        proof.factorId,
      ],
    );
    if (result.rows.length !== 1) throw new Error("Acceptance evidence unavailable.");
    const reply = invitationAcceptanceReply.parse(result.rows[0].reply);
    if (
      reply.state !== "accepted" ||
      reply.id !== command.id ||
      reply.version !== command.version + 1 ||
      reply.memberId !== identity.userId ||
      reply.termsId !== command.termsId ||
      reply.privacyId !== command.privacyId ||
      reply.targetKind !== review.targetKind ||
      reply.role !== review.role ||
      [...reply.sections].sort().join(",") !== [...review.sections].sort().join(",")
    )
      throw new Error("Acceptance receipt mismatch.");
    requireVerifiedStaffIdentity(identity, Boolean(command));
    committing = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") throw new Error("Acceptance commit unconfirmed.");
    // COMMIT acknowledgement is retained even if identity expires during connection cleanup.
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
/** Reads only the exact signed intended identity's token-bound invitation/current documents at AAL1/AAL2; grants no membership. */
export function readInvitationAcceptance(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  id: string,
  digest: string,
) {
  return execute(config, identity, id, digest);
}
/** Consumes own exact acceptance proof and commits identity-preserving membership/legal/history atomically; issues no private handle. */
export function acceptInvitation(
  config: StaffRuntimeConfiguration,
  proof: InvitationAcceptanceProof,
  command: InvitationAcceptanceCommand,
) {
  const parsed = invitationAcceptanceCommand.parse(command);
  consumeInvitationAcceptanceStepUp(proof, parsed);
  return execute(config, proof.identity, parsed.id, parsed.tokenDigest, parsed, proof);
}
