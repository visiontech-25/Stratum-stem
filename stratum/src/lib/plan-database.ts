import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { planCommand, planReply, type PlanCommand } from "./plan-contract";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumePlanStepUp, type PlanStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = `SELECT current_user='stratum_plans' AND session_user<>current_user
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
     OR p.oid NOT IN('app_private.plan_list(text,uuid,uuid)'::regprocedure,
       'app_private.plan_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure))))) AS allowed`;

/** Fresh exact-role TLS transaction. Fixed statements only, no payment provider work, pooling or retry.
 * @param command Exact mutation when present; the existing native list holds the staff lock for preread/receipt checks.
 * @returns Strict ID/version/content/state/publication evidence after acknowledged COMMIT. A lost dispatched
 * mutation/COMMIT stays unknown; a read or preread alone never acknowledges a save.
 */
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  statement: string,
  values: unknown[],
  mutation: boolean,
  command?: PlanCommand,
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
    application_name: "stratum-plans",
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
    await client.query("SET LOCAL ROLE stratum_plans");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Plan authority denied.");
    requireVerifiedStaffIdentity(identity);
    let prior: ReturnType<typeof planReply.parse> | undefined;
    if (mutation) {
      if (!command) throw new Error("Missing exact plan command.");
      const read = await client.query<{ reply: unknown }>(
        "SELECT app_private.plan_list($1::text,$2::uuid,$3::uuid) AS reply",
        values.slice(0, 3),
      );
      if (read.rows.length !== 1) throw new Error("Invalid prior plan evidence.");
      prior = planReply.parse(read.rows[0].reply);
      if (
        prior.state !== "listed" ||
        new Set(prior.records.map((record) => record.id)).size !== prior.records.length
      )
        throw new Error("Invalid prior plans.");
      const current = prior.records.find((record) => record.id === command.id);
      if (
        current
          ? current.version !== command.version
          : command.kind !== "save" || command.version !== 0
      )
        throw Object.assign(new Error("Plan version conflict."), { code: "40001" });
      if (
        (command.kind === "approve" && current?.state !== "draft") ||
        (command.kind === "publish" && current?.state !== "approved") ||
        (command.kind === "withdraw" && !current?.published)
      )
        throw Object.assign(new Error("Plan state conflict."), { code: "40001" });
    }
    requireVerifiedStaffIdentity(identity);
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(statement, values);
    if (result.rows.length !== 1) throw new Error("Invalid plan evidence.");
    const reply = planReply.parse(result.rows[0].reply);
    if (mutation) {
      if (!command || prior?.state !== "listed" || reply.state !== "committed")
        throw new Error("Invalid plan mutation receipt.");
      const current = prior.records.find((record) => record.id === command.id);
      const expectedState =
        command.kind === "save"
          ? "draft"
          : command.kind === "approve"
            ? "approved"
            : command.kind === "publish"
              ? "published"
              : "withdrawn";
      if (
        reply.record.id !== command.id ||
        reply.record.version !== command.version + 1 ||
        reply.record.state !== expectedState ||
        JSON.stringify(reply.record.fields) !==
          JSON.stringify(command.kind === "save" ? command.fields : current?.fields) ||
        reply.record.published !==
          (command.kind === "publish"
            ? true
            : command.kind === "withdraw"
              ? false
              : (current?.published ?? false))
      )
        throw new Error("Exact plan receipt mismatch.");
    } else if (
      reply.state !== "listed" ||
      new Set(reply.records.map((record) => record.id)).size !== reply.records.length
    )
      throw new Error("Invalid plan list receipt.");
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Plan commit unconfirmed.");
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

/** Fixed authorized private catalogue read; cannot read payment/subscription records. */
export function listPlans(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handleDigest: string,
) {
  return execute(
    config,
    identity,
    "SELECT app_private.plan_list($1::text,$2::uuid,$3::uuid) AS reply",
    [handleDigest, identity.userId, identity.authSessionId],
    false,
  );
}

/** Consumes exact own TOTP proof for pricing only, validates locked prior/current fields and acknowledged COMMIT.
 * Existing published snapshots survive save/approve; immutable versions preserve existing agreements.
 */
export function changePlan(
  config: StaffRuntimeConfiguration,
  proof: PlanStepUpProof,
  command: PlanCommand,
) {
  const parsed = planCommand.parse(command);
  consumePlanStepUp(proof, parsed);
  return execute(
    config,
    proof.identity,
    "SELECT app_private.plan_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS reply",
    [
      proof.handleDigest,
      proof.identity.userId,
      proof.identity.authSessionId,
      JSON.stringify(parsed),
      proof.challengeId,
      proof.factorId,
    ],
    true,
    parsed,
  );
}
