import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  faqCommand,
  faqReadCommand,
  faqReply,
  type FaqCommand,
  type FaqReadCommand,
} from "./faq-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeFaqStepUp, type FaqStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_faq' AND session_user<>current_user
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
     OR p.oid NOT IN('app_private.faq_read(text,uuid,uuid,jsonb)'::regprocedure,
       'app_private.faq_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure))))) AS allowed`;

const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.faq_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=4000000 THEN data::text ELSE NULL END AS reply FROM consumed`;
const changeSql = `WITH consumed AS MATERIALIZED (SELECT app_private.faq_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=4000000 THEN data::text ELSE NULL END AS reply FROM consumed`;
function parseReply(value: unknown) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 4000000)
    throw new Error("FAQ receipt unavailable.");
  return faqReply.parse(JSON.parse(value));
}
/** Fresh exact-two FAQ transaction; locked prior content and strict receipt precede acknowledged COMMIT. */
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  candidate: FaqReadCommand,
  command?: FaqCommand,
  proof?: FaqStepUpProof,
) {
  requireVerifiedStaffIdentity(identity);
  const read = faqReadCommand.parse(candidate);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof)) throw new Error("Invalid FAQ proof.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-faq",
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
    await client.query("SET LOCAL ROLE stratum_faq");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("FAQ authority denied.");
    requireVerifiedStaffIdentity(identity);
    const result = await client.query<{ reply: unknown }>(readSql, [
      handle,
      identity.userId,
      identity.authSessionId,
      JSON.stringify(read),
    ]);
    if (result.rows.length !== 1) throw new Error("FAQ read unavailable.");
    const before = parseReply(result.rows[0].reply);
    if (read.kind === "list") {
      if (
        before.state !== "listed" ||
        new Set(before.records.map((row) => row.id)).size !== before.records.length
      )
        throw new Error("FAQ catalogue mismatch.");
    } else if (read.kind === "history") {
      if (
        before.state !== "history" ||
        before.record.id !== read.id ||
        before.entries.some(
          (row) => read.beforeVersion !== null && row.version >= read.beforeVersion,
        )
      )
        throw new Error("FAQ history mismatch.");
    } else if (
      before.state !== "version" ||
      before.record.id !== read.id ||
      before.entry.version !== read.version
    )
      throw new Error("FAQ exact source mismatch.");
    let reply: ReturnType<typeof parseReply> = before;
    if (command && proof) {
      const current =
        before.state === "history" || before.state === "version"
          ? before.record
          : before.state === "listed"
            ? before.records.find((row) => row.id === command.id)
            : undefined;
      if (
        current
          ? current.version !== command.version || current.id !== command.id
          : command.kind !== "save" || command.version !== 0
      )
        return { state: "denied" } as const;
      const sourceVersion = command.kind === "revert" ? command.sourceVersion : null;
      const source =
        before.state === "version" && before.entry.version === sourceVersion
          ? before.entry
          : undefined;
      if (command.kind === "revert" && !source) return { state: "denied" } as const;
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
      if (changed.rows.length !== 1) throw new Error("FAQ receipt unavailable.");
      reply = parseReply(changed.rows[0].reply);
      if (reply.state !== "committed" && reply.state !== "reverted")
        throw new Error("FAQ mutation mismatch.");
      const expectedState =
        command.kind === "save" || command.kind === "revert"
          ? "draft"
          : command.kind === "approve"
            ? "approved"
            : command.kind === "publish"
              ? "published"
              : "withdrawn";
      const fields =
        command.kind === "save"
          ? command.fields
          : command.kind === "revert" && source
            ? { ...source.fields, reviewReference: command.reviewReference }
            : current?.fields;
      if (
        reply.record.id !== command.id ||
        reply.record.version !== command.version + 1 ||
        reply.record.state !== expectedState ||
        JSON.stringify(reply.record.fields) !== JSON.stringify(fields) ||
        reply.record.published !==
          (command.kind === "publish"
            ? true
            : command.kind === "withdraw"
              ? false
              : (current?.published ?? false)) ||
        (command.kind === "revert"
          ? reply.state !== "reverted" || reply.sourceVersion !== command.sourceVersion
          : reply.state !== "committed")
      )
        throw new Error("FAQ exact content receipt mismatch.");
    }
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("FAQ commit unconfirmed.");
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

/** Reads the bounded current admitted FAQ catalogue; no drafts through a public credential or generic table API.
 * @param config Isolated verified-TLS FAQ configuration.
 * @param identity Request-bound signed/live AAL2 identity.
 * @param handleDigest SHA-256 private handle digest.
 * @returns Strict listed/denied result; no mutation or driver details.
 */
export function listFaqs(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
) {
  return execute(config, identity, handleDigest, { kind: "list" });
}
/** Reads ten immutable same-record versions; historical approval never grants current publication authority.
 * @param config Isolated FAQ configuration.
 * @param identity Request-bound current own identity.
 * @param handleDigest Private session SHA-256 digest.
 * @param command Exact same-record history read with native version cursor or null for first page.
 * @returns Strict history/denied; no raw audit or restoration is performed.
 */
export function readFaqHistory(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
  command: Extract<FaqReadCommand, { kind: "history" }>,
) {
  return execute(config, identity, handleDigest, faqReadCommand.parse(command));
}
/** Consumes one exact proof; validates locked prior state and content before acknowledged COMMIT, never retries.
 * @param config Isolated FAQ configuration.
 * @param proof Fresh own one-use exact-command TOTP proof.
 * @param command Strict versioned mutation; revert copies only an exact earlier content version into a new draft.
 * @returns Strict committed/reverted/denied/unknown; invalid proofs throw. Unknown cannot authorize a retry.
 */
export function changeFaq(
  config: StaffRuntimeConfiguration,
  proof: FaqStepUpProof,
  command: FaqCommand,
) {
  const parsed = faqCommand.parse(command);
  consumeFaqStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    proof.handleDigest,
    parsed.kind === "revert"
      ? { kind: "version", id: parsed.id, version: parsed.sourceVersion }
      : { kind: "list" },
    parsed,
    proof,
  );
}
