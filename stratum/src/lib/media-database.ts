import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  mediaCommand,
  mediaDestination,
  mediaReadCommand,
  mediaReply,
  type MediaCommand,
  type MediaReadCommand,
  type MediaPortal,
} from "./media-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeMediaStepUp, type MediaStepUpProof } from "./staff-mfa";
import { imageMediaLink, videoMediaLink } from "./media-link-contract";
import type { MediaRuntimeConfiguration } from "./media-runtime-configuration";

// Two and only two privileged entrypoints, no private rows/helpers or Auth grants.
const authority = `SELECT current_user = 'stratum_media' AND session_user <> current_user
 AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin
   AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolcanlogin
   AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname NOT IN (session_user,current_user)
   AND pg_catalog.pg_has_role(session_user,oid,'MEMBER'))
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner IN (session_user::regrole,current_user::regrole))
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE relowner IN (session_user::regrole,current_user::regrole))
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc WHERE proowner IN (session_user::regrole,current_user::regrole))
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_namespace n
   WHERE r.rolname IN (session_user,current_user) AND n.nspname IN ('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND (pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE') OR (n.nspname<>'app_private' AND pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE'))))
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c
   JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE r.rolname IN (session_user,current_user) AND n.nspname IN ('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND ((c.relkind='S' AND pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE'))
     OR (c.relkind IN ('r','p','v','m','f') AND (pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege(r.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES'))))))
 AND (SELECT count(*)=2 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p
   JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE r.rolname IN (session_user,current_user) AND n.nspname IN ('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR
     (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') AND (n.nspname<>'app_private' OR NOT p.prosecdef
       OR p.proowner<>'stratum_migrator'::regrole OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR p.oid NOT IN ('app_private.media_read(text,uuid,uuid,jsonb)'::regprocedure,
         'app_private.media_change(text,uuid,uuid,text,text,uuid,integer,jsonb,uuid,uuid)'::regprocedure))))) AS allowed`;

const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.media_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
const changeSql = `WITH consumed AS MATERIALIZED (
 SELECT app_private.media_change($1::text,$2::uuid,$3::uuid,$4::text,$5::text,$6::uuid,$7::integer,$8::jsonb,$9::uuid,$10::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
function parseReply(value: unknown) {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 1048576)
    throw new Error("Media transfer unavailable.");
  return mediaReply.parse(JSON.parse(value));
}
/** Locked current/source read and exact receipt validation on fresh TLS; acknowledged COMMIT, never retry. */
async function execute(
  config: MediaRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  candidate: MediaReadCommand,
  command?: MediaCommand,
  proof?: MediaStepUpProof,
) {
  requireVerifiedStaffIdentity(identity);
  const read = mediaReadCommand.parse(candidate);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof))
    throw new Error("Invalid media proof.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-media",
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
    await client.query("SET LOCAL ROLE stratum_media");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Denied media authority.");
    requireVerifiedStaffIdentity(identity);
    const result = await client.query<{ reply: unknown }>(readSql, [
      handle,
      identity.userId,
      identity.authSessionId,
      JSON.stringify(read),
    ]);
    if (result.rows.length !== 1) throw new Error("Media read unavailable.");
    const before = parseReply(result.rows[0].reply);
    if (read.kind === "list") {
      if (
        before.state !== "listed" ||
        new Set(before.records.map((row) => row.id)).size !== before.records.length ||
        before.records.some(
          (row) => row.portal !== read.portal || row.record.destination !== read.destination,
        )
      )
        throw new Error("Media feed mismatch.");
    } else {
      if (before.state !== "history" && before.state !== "version")
        throw new Error("Media source purpose mismatch.");
      if (
        before.record.id !== read.id ||
        before.record.portal !== read.portal ||
        before.record.record.destination !== read.destination
      )
        throw new Error("Media source scope mismatch.");
    }
    if (
      read.kind === "history" &&
      (before.state !== "history" ||
        before.entries.some(
          (row) => read.beforeVersion !== null && row.version >= read.beforeVersion,
        ))
    )
      throw new Error("Media cursor mismatch.");
    if (
      read.kind === "version" &&
      (before.state !== "version" || before.entry.version !== read.version)
    )
      throw new Error("Media version mismatch.");
    let reply: ReturnType<typeof parseReply> = before;
    if (command && proof) {
      const current =
        before.state === "history" || before.state === "version"
          ? before.record
          : before.state === "listed"
            ? before.records.find((row) => row.id === command.id)
            : undefined;
      if (
        command.portal !== read.portal ||
        (command.kind === "save" && command.record.destination !== read.destination) ||
        (current
          ? current.version !== command.version
          : command.kind !== "save" || command.version !== 0)
      )
        return { state: "denied" } as const;
      const source =
        command.kind === "revert" && before.state === "version" ? before.entry : undefined;
      if (command.kind === "revert" && (!source || source.version !== command.sourceVersion))
        return { state: "denied" } as const;
      const candidateFields = command.kind === "save" ? command.record : source?.record;
      if (candidateFields) {
        const url =
          command.portal === "images"
            ? imageMediaLink(candidateFields.url, config.imageHosts).url
            : videoMediaLink(command.portal, candidateFields.url).url;
        if (
          url !== candidateFields.url ||
          (command.portal === "images" && !candidateFields.alt.trim())
        )
          return { state: "denied" } as const;
      }
      const payload =
        command.kind === "save"
          ? command.record
          : command.kind === "revert"
            ? { sourceVersion: command.sourceVersion, reviewReference: command.reviewReference }
            : null;
      requireVerifiedStaffIdentity(identity);
      dispatched = true;
      const changed = await client.query<{ reply: unknown }>(changeSql, [
        handle,
        identity.userId,
        identity.authSessionId,
        command.kind,
        command.portal,
        command.id,
        command.version,
        payload === null ? null : JSON.stringify(payload),
        proof.challengeId,
        proof.factorId,
      ]);
      if (changed.rows.length !== 1) throw new Error("Media receipt unavailable.");
      reply = parseReply(changed.rows[0].reply);
      if (reply.state !== "committed" && reply.state !== "reverted")
        throw new Error("Media mutation purpose mismatch.");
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
          ? command.record
          : command.kind === "revert" && source
            ? { ...source.record, reviewReference: command.reviewReference }
            : current?.record;
      const publication =
        command.kind === "publish"
          ? { version: command.version + 1, destination: fields?.destination }
          : command.kind === "withdraw"
            ? null
            : (current?.publication ?? null);
      if (
        reply.record.id !== command.id ||
        (current && reply.record.publicId !== current.publicId) ||
        reply.record.portal !== command.portal ||
        reply.record.version !== command.version + 1 ||
        reply.record.state !== expectedState ||
        JSON.stringify(reply.record.record) !== JSON.stringify(fields) ||
        JSON.stringify(reply.record.publication) !== JSON.stringify(publication) ||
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
        throw new Error("Media exact receipt mismatch.");
    }
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Media commit unconfirmed.");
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

/** Reads one fixed current media feed without provider fetching or public draft access.
 * @param config Isolated reviewed TLS configuration.
 * @param identity Current request-bound signed/live AAL2 identity.
 * @param handleDigest Private handle SHA-256 digest.
 * @param portal Exact provider/image portal.
 * @param destination Fixed current feed destination.
 * @returns Strict listed/denied; native purpose/permissions remain independent.
 */
export function listMedia(
  config: MediaRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
  portal: MediaPortal,
  destination: string,
) {
  return execute(config, identity, handleDigest, {
    kind: "list",
    portal,
    destination: mediaDestination.parse(destination),
  });
}

/** Reads ten immutable same-record versions; each included destination requires current native permission.
 * @param config Isolated reviewed TLS configuration.
 * @param identity Request-bound current own AAL2 identity.
 * @param handleDigest SHA-256 private handle digest.
 * @param command Exact current portal/destination/record and retained-version cursor, or null for first page.
 * @returns Strict history/denied; historical state never restores approval/publication/rights.
 */
export function readMediaHistory(
  config: MediaRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
  command: Extract<MediaReadCommand, { kind: "history" }>,
) {
  return execute(config, identity, handleDigest, command);
}

/** Consumes one exact proof and verifies locked current/source/result content before acknowledged COMMIT.
 * @param config Isolated TLS/host configuration; URLs are checked without fetching.
 * @param proof Fresh own exact-command one-use TOTP proof.
 * @param command Strict current/source version/content command.
 * @param destination Current exact feed destination, not the earlier source's prospective destination.
 * @returns Strict committed/reverted/denied/unknown; unknown cannot authorize repetition. Invalid proof throws.
 */
export function changeMedia(
  config: MediaRuntimeConfiguration,
  proof: MediaStepUpProof,
  command: MediaCommand,
  destination: string,
) {
  const parsed = mediaCommand.parse(command);
  consumeMediaStepUp(proof, parsed);
  const feed = mediaDestination.parse(destination);
  return execute(
    config,
    proof.identity,
    proof.handleDigest,
    parsed.kind === "revert"
      ? {
          kind: "version",
          portal: parsed.portal,
          destination: feed,
          id: parsed.id,
          version: parsed.sourceVersion,
        }
      : { kind: "list", portal: parsed.portal, destination: feed },
    parsed,
    proof,
  );
}
