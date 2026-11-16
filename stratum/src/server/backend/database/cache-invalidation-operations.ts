import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import {
  cacheClaimReply,
  cacheEvidenceCommand,
  cacheEvidenceReply,
} from "../contracts/cache-invalidation";
import type { CacheDeliveryConfiguration } from "../security/cache-invalidation-configuration";

const authority = `SELECT current_user='stratum_cache_delivery' AND session_user<>current_user
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname NOT IN(session_user,current_user) AND pg_catalog.pg_has_role(session_user,oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE relowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc WHERE proowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_namespace n WHERE r.rolname IN(session_user,current_user)
   AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab') AND (pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE') OR n.nspname<>'app_private' AND pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE')))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab') AND
   ((c.relkind='S' AND pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE')) OR c.relkind IN('r','p','v','m','f') AND
   (pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a
     WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND pg_catalog.has_column_privilege(r.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')))))
 AND (SELECT count(*)=2 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab') AND
   (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE') AND
     (n.nspname<>'app_private' OR NOT p.prosecdef OR p.proowner<>'stratum_migrator'::regrole OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR p.oid NOT IN('app_private.cache_delivery_claim(uuid)'::regprocedure,'app_private.cache_delivery_evidence(jsonb)'::regprocedure)))) AS allowed`;
const claimSql = `WITH consumed AS MATERIALIZED (SELECT app_private.cache_delivery_claim($1::uuid) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=32768 THEN data::text ELSE NULL END AS reply FROM consumed`;
const evidenceSql = `WITH consumed AS MATERIALIZED (SELECT app_private.cache_delivery_evidence($1::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=32768 THEN data::text ELSE NULL END AS reply FROM consumed`;

async function execute<T>(
  config: CacheDeliveryConfiguration,
  request: Request,
  statement: string,
  values: unknown[],
  schema: z.ZodType<T>,
) {
  const fresh = () => {
    if (request.signal.aborted) throw new Error("Cache operation interrupted.");
  };
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-cache-delivery",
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
    fresh();
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_cache_delivery");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Cache authority unavailable.");
    fresh();
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(statement, values);
    if (
      result.rows.length !== 1 ||
      typeof result.rows[0].reply !== "string" ||
      Buffer.byteLength(result.rows[0].reply, "utf8") > 32768
    )
      throw new Error("Cache receipt unavailable.");
    const reply = schema.parse(JSON.parse(result.rows[0].reply));
    fresh();
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Cache commit unconfirmed.");
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !commitAttempted &&
      ["22023", "22P02", "22003", "42501", "40001", "23505", "23514", "54000"].includes(code)
    )
      return { state: "denied" } as const;
    return { state: dispatched ? "unknown" : "denied" } as const;
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Claims only one native oldest-due safe-cache item; acknowledged COMMIT precedes any outbound request.
 * @param config Isolated verified-TLS cache-only configuration.
 * @param request Authenticated fixed handler request; cancellation denies before dispatch.
 * @param attemptId Fresh invocation UUID; replay cannot start another attempt.
 * @returns Strict claim/idle/expired-lease/denied/unknown; no automatic claim retry or queue loop.
 */
export function claimCacheInvalidation(
  config: CacheDeliveryConfiguration,
  request: Request,
  attemptId: string,
) {
  const id = z.string().uuid().parse(attemptId);
  return execute(
    config,
    request,
    claimSql,
    [id],
    cacheClaimReply.refine((reply) => reply.state !== "claimed" || reply.attemptId === id),
  );
}
/** Stores exact native event/attempt/tag outcome after validating the public acknowledgement.
 * @param config Dedicated cache capability.
 * @param request Authenticated request with bounded lifetime.
 * @param command Fixed same-attempt evidence; unknown is not refreshed-content proof.
 * @returns Exact evidence/denied/unknown after COMMIT; never retries evidence automatically.
 */
export function recordCacheInvalidation(
  config: CacheDeliveryConfiguration,
  request: Request,
  command: z.infer<typeof cacheEvidenceCommand>,
) {
  const parsed = cacheEvidenceCommand.parse(command);
  return execute(
    config,
    request,
    evidenceSql,
    [JSON.stringify(parsed)],
    cacheEvidenceReply.refine(
      (reply) =>
        reply.id === parsed.id &&
        reply.attemptId === parsed.attemptId &&
        reply.outcome === parsed.outcome &&
        JSON.stringify(reply.tags) === JSON.stringify(parsed.tags) &&
        (!reply.exhausted || reply.outcome === "unknown"),
    ),
  );
}
