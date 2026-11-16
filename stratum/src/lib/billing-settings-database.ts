import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  billingSettingsCommand,
  billingSettingsReply,
  type BillingSettingsCommand,
  type BillingSettingsRecord,
  type BillingSettingsReply,
} from "./billing-settings-contract";
import { paymentCustomerAuthorityCheck } from "../server/backend/database/payment-customer-authority";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeBillingSettingsStepUp, type BillingSettingsStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

const authority = paymentCustomerAuthorityCheck
  .replaceAll("stratum_payment_customer", "stratum_billing")
  .replace("count(*)=1", "count(*)=2")
  .replace(
    "p.oid<>'app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)'::regprocedure",
    "p.oid NOT IN('app_private.billing_read(text,uuid,uuid,jsonb)'::regprocedure,'app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text)'::regprocedure)",
  );
/** Presentation preread only; native current cofounder/session/version/MFA checks remain authoritative. */
export function billingSettingsCanChange(
  before: BillingSettingsRecord | null,
  command: BillingSettingsCommand,
): boolean {
  return before
    ? before.version === command.version &&
        (command.kind !== "policy_approve" || before.state === "draft") &&
        (command.kind !== "policy_publish" || before.state === "approved") &&
        (command.kind !== "policy_withdraw" || before.published)
    : command.kind === "policy_save" && command.version === 0;
}
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command?: BillingSettingsCommand,
  proof?: BillingSettingsStepUpProof,
): Promise<BillingSettingsReply> {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle) || (command && !proof))
    throw new Error("Exact policy proof required.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-billing-policy",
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
    commitStarted = false;
  function parse(text: unknown) {
    if (typeof text !== "string" || Buffer.byteLength(text) > 32768)
      throw new Error("Bounded policy receipt required.");
    return billingSettingsReply.parse(JSON.parse(text));
  }
  try {
    await client.connect();
    requireVerifiedStaffIdentity(identity);
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_billing");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Exact policy catalog required.");
    const result = await client.query<{ reply: string }>(
      `WITH consumed AS MATERIALIZED (
      SELECT app_private.billing_read($1::text,$2::uuid,$3::uuid,'{"kind":"policy_current"}'::jsonb) AS data)
      SELECT CASE WHEN octet_length(data::text)<=32768 THEN data::text ELSE NULL END AS reply FROM consumed`,
      [handle, identity.userId, identity.authSessionId],
    );
    if (result.rows.length !== 1) throw new Error("Policy read unavailable.");
    let reply = parse(result.rows[0].reply);
    if (reply.state !== "policy") throw new Error("Wrong policy read purpose.");
    if (command && proof) {
      if (!billingSettingsCanChange(reply.record, command)) return { state: "denied" };
      const before = reply.record;
      requireVerifiedStaffIdentity(identity);
      dispatched = true;
      const changed = await client.query<{ reply: string }>(
        `WITH consumed AS MATERIALIZED (
        SELECT app_private.billing_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid,'reviewed_explicit_calendar_month') AS data)
        SELECT CASE WHEN octet_length(data::text)<=32768 THEN data::text ELSE NULL END AS reply FROM consumed`,
        [
          handle,
          identity.userId,
          identity.authSessionId,
          JSON.stringify(command),
          proof.challengeId,
          proof.factorId,
        ],
      );
      if (changed.rows.length !== 1) throw new Error("Policy change unavailable.");
      reply = parse(changed.rows[0].reply);
      if (
        reply.state !== "committed" ||
        reply.operation !== command.kind ||
        reply.record.version !== command.version + 1 ||
        reply.record.state !==
          (
            {
              policy_save: "draft",
              policy_approve: "approved",
              policy_publish: "published",
              policy_withdraw: "withdrawn",
            } as const
          )[command.kind] ||
        JSON.stringify(reply.record.fields) !==
          JSON.stringify(command.kind === "policy_save" ? command.fields : before?.fields) ||
        reply.record.published !==
          (command.kind === "policy_publish"
            ? true
            : command.kind === "policy_withdraw"
              ? false
              : (before?.published ?? false))
      )
        throw new Error("Exact policy receipt mismatch.");
    }
    requireVerifiedStaffIdentity(identity);
    commitStarted = true;
    if ((await client.query("COMMIT")).command !== "COMMIT")
      throw new Error("Policy COMMIT unknown.");
    if (!command) requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !commitStarted &&
      ["22023", "22P02", "22003", "42501", "40001", "23505", "23514"].includes(code)
    ) {
      let rolledBack = false;
      try {
        rolledBack = (await client.query("ROLLBACK")).command === "ROLLBACK";
      } catch {
        /* Cancellation is not rollback evidence. */
      }
      if (rolledBack) return { state: "denied" };
    }
    return { state: command && dispatched ? "unknown" : "denied" };
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Explicit native cofounder-only policy read with verified TLS/exact catalog; no mutation or public projection. */
export function readBillingSettings(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
): Promise<BillingSettingsReply> {
  return execute(config, identity, handle);
}
/** Consumes one own exact-command proof; locked preread and strict receipt precede acknowledged COMMIT, without retries. */
export function changeBillingSettings(
  config: StaffRuntimeConfiguration,
  proof: BillingSettingsStepUpProof,
  command: BillingSettingsCommand,
): Promise<BillingSettingsReply> {
  const parsed = billingSettingsCommand.parse(command);
  consumeBillingSettingsStepUp(proof, parsed);
  return execute(config, proof.identity, proof.handleDigest, parsed, proof);
}
