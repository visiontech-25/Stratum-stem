import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeIotStepUp, type IotStepUpProof } from "./staff-mfa";
import { iotCommand, iotStored, type IotCommand } from "./iot-contract";
import { iotPublicReply, iotProjectSlug } from "./iot-public-contract";
import { liveDashboard, liveSample, type LiveSample } from "./live-dashboard-contract";
import type { IotConfiguration } from "./iot-configuration";

const signatures = {
  admin: [
    "app_private.iot_admin_read(text,uuid,uuid,uuid)",
    "app_private.iot_admin_change(text,uuid,uuid,jsonb,uuid,uuid)",
  ],
  reader: [
    "app_private.iot_live_claim(text)",
    "app_private.iot_live_record(text,uuid,integer,jsonb)",
  ],
} as const;
function authority(capability: IotConfiguration["capability"]) {
  const role = `stratum_iot_${capability}`,
    allowed = signatures[capability].map((value) => `'${value}'::regprocedure`).join(",");
  return `SELECT current_user='${role}' AND session_user<>current_user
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
   AND (pg_catalog.has_schema_privilege(r.oid,n.oid,'CREATE') OR n.nspname<>'app_private' AND pg_catalog.has_schema_privilege(r.oid,n.oid,'USAGE')))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND (c.relkind='S' AND pg_catalog.has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE')
     OR c.relkind IN('r','p','v','m','f') AND (pg_catalog.has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege(r.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')))))
 AND (SELECT count(*)=2 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE r.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
   AND (pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR pg_catalog.has_function_privilege(r.oid,p.oid,'EXECUTE')
     AND (n.nspname<>'app_private' OR NOT p.prosecdef OR p.proowner<>'stratum_migrator'::regrole
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[] OR p.oid NOT IN(${allowed})))) AS allowed`;
}

async function execute<T>(
  config: IotConfiguration,
  sql: string,
  values: unknown[],
  schema: z.ZodType<T>,
  signal: AbortSignal,
  identity?: VerifiedStaffIdentity,
): Promise<T> {
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: `stratum-iot-${config.capability}`,
    ssl: {
      ca: config.databaseCa,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, certificate) =>
        checkServerIdentity(config.databaseHostname, certificate),
    },
    sslnegotiation: "postgres",
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  client.on("error", () => undefined);
  const current = () => {
    if (signal.aborted) throw new Error("IoT request expired.");
    if (identity) requireVerifiedStaffIdentity(identity);
  };
  const cancel = () => {
    void client.end().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    current();
    await client.connect();
    current();
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query(
      config.capability === "admin"
        ? "SET LOCAL ROLE stratum_iot_admin"
        : "SET LOCAL ROLE stratum_iot_reader",
    );
    const checked = await client.query<{ allowed: boolean }>(authority(config.capability));
    if (checked.rows.length !== 1 || checked.rows[0].allowed !== true)
      throw new Error("IoT capability unavailable.");
    current();
    const result = await client.query<{ reply: unknown }>(
      `WITH consumed AS MATERIALIZED (${sql})
      SELECT CASE WHEN pg_catalog.octet_length(data::text)<=32768 THEN data::text ELSE NULL END AS reply FROM consumed`,
      values,
    );
    const raw = result.rows[0]?.reply;
    if (
      result.rows.length !== 1 ||
      typeof raw !== "string" ||
      Buffer.byteLength(raw, "utf8") > 32768
    )
      throw new Error("IoT receipt unavailable.");
    const parsed = schema.parse(JSON.parse(raw));
    current();
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("IoT commit unconfirmed.");
    return parsed;
  } finally {
    signal.removeEventListener("abort", cancel);
    await client.end().catch(() => undefined);
  }
}

/** Read one existing dashboard under current native staff/portfolio authority. Returns encrypted server-only data or throws. */
export function readIotProject(
  config: IotConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  id: string,
  signal: AbortSignal,
) {
  if (config.capability !== "admin" || !/^[a-f0-9]{64}$/.test(handle))
    throw new Error("IoT authority unavailable.");
  return execute(
    config,
    "SELECT app_private.iot_admin_read($1::text,$2::uuid,$3::uuid,$4::uuid) AS data",
    [handle, identity.userId, identity.authSessionId, z.string().uuid().parse(id)],
    iotStored.refine((value) => value.id === id),
    signal,
    identity,
  );
}
/** Consume an exact own-TOTP proof and commit one versioned configuration/verification/disable operation.
 * Native receipt identity/version is checked before COMMIT. Throws on denial or an unknown outcome; callers never retry automatically.
 */
export function changeIotProject(
  config: IotConfiguration,
  proof: IotStepUpProof,
  command: IotCommand,
  signal: AbortSignal,
) {
  if (config.capability !== "admin") throw new Error("IoT authority unavailable.");
  const parsed = iotCommand.parse(command);
  consumeIotStepUp(proof, parsed);
  return execute(
    config,
    "SELECT app_private.iot_admin_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data",
    [
      proof.handleDigest,
      proof.identity.userId,
      proof.identity.authSessionId,
      JSON.stringify(parsed),
      proof.challengeId,
      proof.factorId,
    ],
    iotStored.refine((value) => value.id === parsed.id && value.version === parsed.version + 1),
    signal,
    proof.identity,
  );
}

const claim = z.strictObject({
  state: z.literal("claimed"),
  slug: iotProjectSlug,
  id: z.string().uuid(),
  version: z.number().int().positive(),
  credentialVersion: z.number().int().positive(),
  envelope: z.string().max(4200),
  claimId: z.string().uuid(),
  publicationVersion: z.number().int().positive(),
  dashboard: liveDashboard,
  previous: liveSample.nullable(),
});
/** Claim a bounded acquisition only for a verified current publication; otherwise return a public-safe state. */
export function claimIotLive(config: IotConfiguration, slug: string, signal: AbortSignal) {
  if (config.capability !== "reader") throw new Error("IoT authority unavailable.");
  return execute(
    config,
    "SELECT app_private.iot_live_claim($1::text) AS data",
    [iotProjectSlug.parse(slug)],
    z.union([claim, iotPublicReply]).refine((value) => value.slug === slug),
    signal,
  );
}
/** Record an actual acquired sample against its lease/generation, or an unavailable attempt (null).
 * Returns public fields only after current publication and verification are rechecked natively; throws on unconfirmed COMMIT.
 */
export function recordIotLive(
  config: IotConfiguration,
  slug: string,
  claimId: string,
  version: number,
  sample: LiveSample | null,
  signal: AbortSignal,
) {
  if (config.capability !== "reader") throw new Error("IoT authority unavailable.");
  return execute(
    config,
    "SELECT app_private.iot_live_record($1::text,$2::uuid,$3::integer,$4::jsonb) AS data",
    [
      iotProjectSlug.parse(slug),
      z.string().uuid().parse(claimId),
      z.number().int().positive().parse(version),
      sample ? JSON.stringify(liveSample.parse(sample)) : null,
    ],
    iotPublicReply.refine((value) => value.slug === slug),
    signal,
  );
}
