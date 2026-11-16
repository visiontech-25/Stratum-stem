import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { invitationCommand, invitationReply, type InvitationCommand } from "./invitation-contract";
import { sealInvitationToken } from "./invitation-envelope";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeInvitationStepUp, type InvitationStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_invitations' AND session_user<>current_user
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
     OR p.oid NOT IN('app_private.invitation_list(text,uuid,uuid,uuid)'::regprocedure,
       'app_private.invitation_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure))))) AS allowed`;

async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  after: string | null,
  proof?: InvitationStepUpProof,
  command?: InvitationCommand,
  envelope?: { tokenDigest: string; tokenEnvelope: string },
) {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle)) throw new Error("Invalid invitation handle digest.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-invitations",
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
    await client.query("SET LOCAL ROLE stratum_invitations");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Invitation authority denied.");
    requireVerifiedStaffIdentity(identity);
    dispatched = true;
    const result =
      command && proof
        ? await client.query<{ reply: unknown }>(
            "SELECT app_private.invitation_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS reply",
            [
              handle,
              identity.userId,
              identity.authSessionId,
              JSON.stringify({ ...command, ...envelope }),
              proof.challengeId,
              proof.factorId,
            ],
          )
        : await client.query<{ reply: unknown }>(
            "SELECT app_private.invitation_list($1::text,$2::uuid,$3::uuid,$4::uuid) AS reply",
            [handle, identity.userId, identity.authSessionId, after],
          );
    if (result.rows.length !== 1) throw new Error("Invitation evidence unavailable.");
    const reply = invitationReply.parse(result.rows[0].reply);
    if (command) {
      if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.invitation.id !== command.id ||
        reply.invitation.version !== command.version + 1 ||
        reply.invitation.state !== (command.kind === "revoke" ? "revoked" : "pending") ||
        (command.kind !== "revoke" && reply.invitation.delivery !== "queued") ||
        reply.deliveryEvidence !== undefined ||
        (command.kind === "deliver" && reply.invitation.deliverable) ||
        (command.kind === "create" &&
          (reply.invitation.intendedUserId !== command.fields.intendedUserId ||
            reply.invitation.email !== command.fields.email ||
            reply.invitation.targetKind !== command.fields.targetKind ||
            reply.invitation.role !== command.fields.role ||
            [...reply.invitation.sections].sort().join(",") !==
              [...command.fields.sections].sort().join(",")))
      )
        throw new Error("Invitation commit mismatch.");
    } else if (
      reply.state !== "invitations" ||
      reply.invitations.some(
        (item, index) =>
          (after !== null && item.id <= after) ||
          (index > 0 && reply.invitations[index - 1].id >= item.id),
      )
    )
      throw new Error("Invitation read mismatch.");
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") throw new Error("Invitation commit unconfirmed.");
    requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !commitAttempted &&
      ["22023", "22P02", "42501", "40001", "23505", "23514", "54000"].includes(code)
    )
      return { state: "denied" } as const;
    return { state: command && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Reads bounded private invitation metadata only; acceptance credentials/envelopes never enter the projection. */
export function readInvitations(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  after: string | null = null,
) {
  return execute(config, identity, handle, after);
}
/** Consumes exact own-TOTP invitation proof and generates a server-only sealed token before the fixed native write.
 * @param config Dedicated reviewed runtime/envelope key; no provider network operation occurs here.
 * @returns Matching acknowledged version/lifecycle receipt, denied or unknown; queued never means delivered or accepted membership.
 */
export function changeInvitation(
  config: StaffRuntimeConfiguration & { envelopeKey: string },
  proof: InvitationStepUpProof,
  command: InvitationCommand,
) {
  const parsed = invitationCommand.parse(command);
  consumeInvitationStepUp(proof, parsed);
  const envelope =
    parsed.kind === "create" || parsed.kind === "resend"
      ? sealInvitationToken(parsed.id, parsed.version + 1, config.envelopeKey)
      : undefined;
  return execute(config, proof.identity, proof.handleDigest, null, proof, parsed, envelope);
}
