import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  rightsReadCommand,
  rightsChangeCommand,
  rightsReply,
  type RightsReadCommand,
  type RightsChangeCommand,
} from "./rights-contract";
import { consumeRightsStepUp, type RightsStepUpProof } from "./staff-mfa";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";
const authority = `SELECT current_user='stratum_rights' AND session_user<>current_user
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
 'app_private.rights_read(text,uuid,uuid,jsonb)'::regprocedure,'app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure)))) AS allowed`;
const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.rights_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
const changeSql = `WITH consumed AS MATERIALIZED (SELECT app_private.rights_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply,
 CASE WHEN data->>'state'='corrected' THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((data->'profile')::text,'UTF8')),'hex') ELSE NULL END AS profile_digest,
 CASE WHEN data->>'state' IN('exported','released') THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((data->'page')::text,'UTF8')),'hex') ELSE NULL END AS page_digest FROM consumed`;
function parseReply(value: unknown) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 1048576)
    throw new Error("Rights receipt unavailable.");
  return rightsReply.parse(JSON.parse(value));
}
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  read: RightsReadCommand,
  command?: RightsChangeCommand,
  proof?: RightsStepUpProof,
) {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof))
    throw new Error("Invalid rights proof.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-rights",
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
    await client.query("SET LOCAL ROLE stratum_rights");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Rights authority unavailable.");
    requireVerifiedStaffIdentity(identity);
    const result = await client.query<{ reply: unknown }>(readSql, [
      handle,
      identity.userId,
      identity.authSessionId,
      JSON.stringify(read),
    ]);
    if (result.rows.length !== 1) throw new Error("Rights read unavailable.");
    const readReply = parseReply(result.rows[0].reply);
    if (
      read.kind === "queue"
        ? readReply.state !== "queue" ||
          readReply.status !== read.status ||
          readReply.entries.some((row) => row.id === read.after)
        : read.kind === "record"
          ? readReply.state !== "record" ||
            readReply.id !== read.id ||
            readReply.entries.some((row) => row.id === read.after)
          : read.kind === "disclosures"
            ? readReply.state !== "disclosures" ||
              readReply.id !== read.id ||
              readReply.entries.some((row) => row.id === read.after)
            : read.kind === "retention_history"
              ? readReply.state !== "retention_history" ||
                readReply.id !== read.id ||
                readReply.entries.some((row) => row.id === read.after)
              : read.kind === "redactions"
                ? readReply.state !== "redactions" ||
                  readReply.id !== read.id ||
                  readReply.entries.some((row) => row.id === read.after)
                : readReply.state !== "redaction_target" ||
                  readReply.record.id !== read.id ||
                  readReply.report.id !== read.reportId
    )
      throw new Error("Rights read mismatch.");
    const before = readReply.state === "redaction_target" ? readReply.record : readReply;
    let reply = readReply;
    if (command && proof) {
      if (
        before.state !== "record" ||
        before.version !== command.version ||
        before.id !== command.id
      )
        return { state: "denied" } as const;
      requireVerifiedStaffIdentity(identity);
      dispatched = true;
      const mutation = await client.query<{
        reply: unknown;
        profile_digest: unknown;
        page_digest: unknown;
      }>(changeSql, [
        handle,
        identity.userId,
        identity.authSessionId,
        JSON.stringify(command),
        proof.challengeId,
        proof.factorId,
      ]);
      if (mutation.rows.length !== 1) throw new Error("Rights receipt unavailable.");
      reply = parseReply(mutation.rows[0].reply);
      if (command.kind === "redact_support") {
        const prior = readReply.state === "redaction_target" ? readReply.report : null;
        if (
          !prior ||
          prior.redactedAt !== null ||
          prior.version !== command.reportVersion ||
          prior.id !== command.reportId ||
          before.privacyPolicy?.version !== command.policyVersion ||
          before.privacyPolicy.legalHold ||
          !before.privacyPolicy.retentionDueAt ||
          reply.state !== "support_redacted" ||
          reply.record.id !== before.id ||
          reply.record.version !== before.version ||
          reply.record.requestType !== before.requestType ||
          reply.record.status !== before.status ||
          reply.record.assignedTo !== before.assignedTo ||
          reply.record.createdAt !== before.createdAt ||
          reply.record.updatedAt !== before.updatedAt ||
          reply.report.id !== prior.id ||
          reply.report.version !== prior.version + 1 ||
          reply.report.status !== prior.status ||
          reply.report.category !== prior.category ||
          reply.report.createdAt !== prior.createdAt ||
          reply.report.replyCount !== prior.replyCount ||
          Date.parse(reply.report.updatedAt) < Date.parse(prior.updatedAt) ||
          Date.parse(reply.redaction.createdAt) < Date.parse(before.privacyPolicy.retentionDueAt) ||
          reply.redaction.policyVersion !== command.policyVersion ||
          reply.redaction.previousVersion !== command.reportVersion ||
          reply.redaction.reviewReference !== command.reviewReference ||
          reply.redaction.lawfulBasisReference !== command.lawfulBasisReference
        )
          throw new Error("Support redaction receipt mismatch.");
      } else if (command.kind === "retention" || command.kind === "hold") {
        const previous = before.privacyPolicy;
        if (
          reply.state !== "retention_saved" ||
          reply.operation !== command.kind ||
          reply.record.id !== before.id ||
          reply.record.version !== before.version ||
          reply.record.requestType !== before.requestType ||
          reply.record.status !== before.status ||
          reply.record.assignedTo !== before.assignedTo ||
          reply.record.createdAt !== before.createdAt ||
          reply.record.updatedAt !== before.updatedAt ||
          (previous?.version ?? 0) !== command.policyVersion ||
          reply.policy.version !== command.policyVersion + 1 ||
          reply.policy.reviewReference !== command.reviewReference ||
          (previous && Date.parse(reply.policy.createdAt) < Date.parse(previous.createdAt)) ||
          (command.kind === "retention" &&
            (Date.parse(reply.policy.retentionDueAt ?? "") !== Date.parse(command.dueAt) ||
              reply.policy.retentionReference !== command.reviewReference ||
              reply.policy.legalHold !== (previous?.legalHold ?? false) ||
              reply.policy.holdReference !== (previous?.holdReference ?? null))) ||
          (command.kind === "hold" &&
            (reply.policy.legalHold !== command.held ||
              reply.policy.holdReference !== command.reviewReference ||
              reply.policy.retentionDueAt !== (previous?.retentionDueAt ?? null) ||
              reply.policy.retentionReference !== (previous?.retentionReference ?? null)))
        )
          throw new Error("Retention receipt mismatch.");
      } else if (command.kind === "export_page") {
        if (
          reply.state !== "exported" ||
          reply.record.id !== before.id ||
          reply.record.version !== before.version ||
          reply.record.requestType !== before.requestType ||
          reply.record.status !== before.status ||
          reply.record.assignedTo !== before.assignedTo ||
          reply.record.createdAt !== before.createdAt ||
          reply.record.updatedAt !== before.updatedAt ||
          reply.page.scope !== command.scope ||
          reply.disclosure.after !== command.after ||
          reply.disclosure.reviewReference !== command.reviewReference ||
          mutation.rows[0].page_digest !== reply.disclosure.pageDigest ||
          reply.page.entries.some(
            (row) => (row.kind === "profile" || row.kind === "contacts") && row.id !== before.id,
          )
        )
          throw new Error("Data-page receipt mismatch.");
      } else if (command.kind === "release_page") {
        if (
          reply.state !== "released" ||
          reply.record.id !== before.id ||
          reply.record.version !== before.version ||
          reply.record.requestType !== before.requestType ||
          reply.record.status !== before.status ||
          reply.record.assignedTo !== before.assignedTo ||
          reply.record.createdAt !== before.createdAt ||
          reply.record.updatedAt !== before.updatedAt ||
          reply.release.disclosureId !== command.disclosureId ||
          reply.release.pageDigest !== command.pageDigest ||
          reply.release.notice !== command.notice ||
          mutation.rows[0].page_digest !== command.pageDigest ||
          reply.page.entries.some(
            (row) => (row.kind === "profile" || row.kind === "contacts") && row.id !== before.id,
          )
        )
          throw new Error("Account release receipt mismatch.");
      } else if (command.kind === "correct") {
        const previous = before.correctionProfile;
        if (
          !previous ||
          reply.state !== "corrected" ||
          reply.record.id !== command.id ||
          reply.record.version !== command.version + 1 ||
          reply.record.requestType !== before.requestType ||
          reply.record.createdAt !== before.createdAt ||
          reply.record.assignedTo !== before.assignedTo ||
          Date.parse(reply.record.updatedAt) < Date.parse(before.updatedAt) ||
          reply.profile.version !== command.profileVersion + 1 ||
          previous.version !== command.profileVersion ||
          reply.profile.accountType !== previous.accountType ||
          reply.profile.fullName !== command.fullName ||
          reply.profile.companyName !== command.companyName ||
          reply.correction.reviewReference !== command.reviewReference ||
          reply.correction.decisionNotice !== command.notice ||
          mutation.rows[0].profile_digest !== reply.correction.profileDigest
        )
          throw new Error("Correction receipt mismatch.");
      } else if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.record.id !== command.id ||
        reply.record.version !== command.version + 1 ||
        reply.record.requestType !== before.requestType ||
        reply.record.createdAt !== before.createdAt ||
        Date.parse(reply.record.updatedAt) < Date.parse(before.updatedAt) ||
        reply.event.version !== reply.record.version ||
        reply.event.kind !== command.kind ||
        reply.event.status !== reply.record.status ||
        reply.event.assignedTo !== reply.record.assignedTo ||
        reply.event.createdAt !== reply.record.updatedAt ||
        (command.kind === "assign" &&
          (reply.record.assignedTo !== command.assignedTo ||
            reply.record.status !== before.status ||
            reply.event.reviewReference !== before.reviewReference ||
            reply.event.reviewDueAt !== before.reviewDueAt ||
            reply.event.decisionNotice !== before.decisionNotice)) ||
        (command.kind === "review" &&
          (reply.record.status !== "reviewing" ||
            reply.record.assignedTo !== before.assignedTo ||
            reply.event.reviewReference !== command.reviewReference ||
            Date.parse(reply.event.reviewDueAt ?? "") !== Date.parse(command.dueAt) ||
            reply.event.decisionNotice !== null)) ||
        (command.kind === "decline" &&
          (reply.record.status !== "declined" ||
            reply.record.assignedTo !== before.assignedTo ||
            reply.event.reviewReference !== command.reviewReference ||
            reply.event.reviewDueAt !== before.reviewDueAt ||
            reply.event.decisionNotice !== command.notice))
      )
        throw new Error("Rights receipt mismatch.");
    }
    requireVerifiedStaffIdentity(identity);
    committing = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Rights commit unconfirmed.");
    if (!command || command.kind === "export_page") requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !committing &&
      ["22023", "22P02", "22007", "22008", "42501", "40001", "23505", "23514", "54000"].includes(
        code,
      )
    ) {
      let rolledBack = false;
      try {
        rolledBack = (await client.query("ROLLBACK")).command === "ROLLBACK";
      } catch {
        /* Cancellation is not rollback evidence. */
      }
      if (rolledBack) return { state: "denied" } as const;
    }
    return { state: command && dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Reads a bounded cofounder queue/exact request using current native admission; no contact or bulk export.
 * @param config Isolated verified-TLS capability configuration.
 * @param identity Request-bound signed/live AAL2 identity.
 * @param handle Lowercase SHA-256 private handle digest.
 * @param command Strict native queue/record/disclosure-history cursor command.
 * @returns Strict read or denied; no mutation is attempted and no driver error is disclosed.
 */
export function readRights(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command: RightsReadCommand,
) {
  return execute(config, identity, handle, rightsReadCommand.parse(command));
}
/** Consumes one exact own proof, validates locked prior state and receipt before acknowledged COMMIT; never retries.
 * @param config Isolated rights configuration; actual correction is distinct from triage.
 * @param proof Distinct one-use same-request own TOTP proof.
 * @param command Exact versioned triage, correction, bounded data page, retention/hold or one-report support redaction command.
 * @returns Strict committed/corrected/exported/released/retention_saved/support_redacted/denied/unknown; invalid proofs throw, ambiguity never permits repetition.
 */
export function changeRights(
  config: StaffRuntimeConfiguration,
  proof: RightsStepUpProof,
  command: RightsChangeCommand,
) {
  const parsed = rightsChangeCommand.parse(command);
  consumeRightsStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    proof.handleDigest,
    parsed.kind === "redact_support"
      ? { kind: "redaction_target", id: parsed.id, reportId: parsed.reportId }
      : { kind: "record", id: parsed.id, after: null },
    parsed,
    proof,
  );
}
