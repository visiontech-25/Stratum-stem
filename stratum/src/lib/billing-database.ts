import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  billingCommand,
  billingReadCommand,
  billingReply,
  billingSheetRead,
  billingSheetReply,
  billingCostCommand,
  validateBillingSheetRead,
  billingCostReceiptMatches,
  type BillingCostCommand,
  type BillingSheetRead,
  type BillingSheetReply,
  type BillingCommand,
  type BillingReadCommand,
  type BillingReply,
} from "./billing-contract";
import { billingEvidenceCanChange, billingReceiptMatches } from "./billing-evidence-guards";
import { paymentCustomerAuthorityCheck } from "../server/backend/database/payment-customer-authority";
import { requireVerifiedStaffIdentity, type VerifiedStaffIdentity } from "./staff-live-identity";
import { consumeBillingStepUp, type BillingStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

// Reuse the hardened catalog-only check, with this domain's exact two signatures, never dynamic caller SQL.
const authority = paymentCustomerAuthorityCheck
  .replaceAll("stratum_payment_customer", "stratum_billing")
  .replace("count(*)=1", "count(*)=2")
  .replace(
    "p.oid<>'app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)'::regprocedure",
    "p.oid NOT IN('app_private.billing_read(text,uuid,uuid,jsonb)'::regprocedure,'app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text)'::regprocedure)",
  );
const readSql = `WITH consumed AS MATERIALIZED (SELECT app_private.billing_read($1::text,$2::uuid,$3::uuid,$4::jsonb) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=CASE WHEN $4::jsonb->>'kind'='sheet_export' THEN 2097152 ELSE 1048576 END THEN data::text ELSE NULL END AS reply FROM consumed`;
const changeSql = `WITH consumed AS MATERIALIZED (SELECT app_private.billing_change($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid,$7::text) AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`;
function parse(value: unknown): BillingReply {
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > 1048576)
    throw new Error("Billing evidence unavailable.");
  return billingReply.parse(JSON.parse(value));
}
function readMatches(reply: BillingReply, command: BillingReadCommand) {
  if (command.kind === "record") {
    if (
      reply.state !== "record" ||
      (reply.evidence !== null && reply.evidence.record.reference !== command.reference)
    )
      throw new Error("Wrong billing record.");
  } else if (
    reply.state !== "listed" ||
    new Set(reply.records.map((row) => row.reference)).size !== reply.records.length ||
    reply.records.some((row) => row.reference === command.after) ||
    (reply.next !== null &&
      (reply.records.length !== 30 ||
        reply.next !== reply.records.at(-1)?.reference ||
        reply.next === command.after))
  )
    throw new Error("Wrong billing continuation.");
}
/** Preread precondition only; native session/customer locks, actual comparison and conflict checks remain authoritative. */
export function billingCanChange(reply: BillingReply, command: BillingCommand): boolean {
  return (
    reply.state === "record" &&
    reply.evidence !== null &&
    billingEvidenceCanChange(reply.evidence, command)
  );
}
async function execute(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command: BillingReadCommand | BillingSheetRead,
  mutation?: BillingCommand | BillingCostCommand,
  proof?: BillingStepUpProof,
): Promise<BillingReply | BillingSheetReply> {
  requireVerifiedStaffIdentity(identity);
  if (!/^[a-f0-9]{64}$/.test(handle) || (mutation && !proof))
    throw new Error("Billing proof required.");
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-billing",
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
    await client.query("SET LOCAL ROLE stratum_billing");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Billing catalog denied.");
    const result = await client.query<{ reply: unknown }>(readSql, [
      handle,
      identity.userId,
      identity.authSessionId,
      JSON.stringify(command),
    ]);
    if (result.rows.length !== 1) throw new Error("Billing read missing.");
    const reporting =
      command.kind === "sheet" ||
      command.kind === "sheet_export" ||
      command.kind === "costs" ||
      command.kind === "cost_record";
    const text = result.rows[0].reply;
    const maximum = command.kind === "sheet_export" ? 2097152 : 1048576;
    if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > maximum)
      throw new Error("Billing read bound exceeded.");
    let reply: BillingReply | BillingSheetReply;
    if (reporting)
      reply = validateBillingSheetRead(JSON.parse(text), billingSheetRead.parse(command));
    else {
      reply = parse(text);
      readMatches(reply, billingReadCommand.parse(command));
    }
    if (mutation && proof) {
      if (mutation.kind === "cost_save") {
        if (
          reply.state !== "cost_record" ||
          !reply.canWrite ||
          (reply.record?.version ?? 0) !== mutation.version ||
          reply.record?.fields.reviewReference === mutation.fields.reviewReference
        )
          return { state: "denied" };
        requireVerifiedStaffIdentity(identity);
        dispatched = true;
        const changed = await client.query<{ reply: unknown }>(changeSql, [
          handle,
          identity.userId,
          identity.authSessionId,
          JSON.stringify(mutation),
          proof.challengeId,
          proof.factorId,
          "reviewed_explicit_calendar_month",
        ]);
        if (
          changed.rows.length !== 1 ||
          typeof changed.rows[0].reply !== "string" ||
          Buffer.byteLength(changed.rows[0].reply, "utf8") > 1048576
        )
          throw new Error("Cost receipt missing.");
        reply = billingSheetReply.parse(JSON.parse(changed.rows[0].reply));
        if (!billingCostReceiptMatches(reply, mutation))
          throw new Error("Exact cost receipt mismatch.");
      } else {
        const financial = billingReply.parse(reply);
        if (
          !billingCanChange(financial, mutation) ||
          financial.state !== "record" ||
          !financial.evidence
        )
          return { state: "denied" };
        const before = financial.evidence;
        requireVerifiedStaffIdentity(identity);
        dispatched = true;
        const changed = await client.query<{ reply: unknown }>(changeSql, [
          handle,
          identity.userId,
          identity.authSessionId,
          JSON.stringify(mutation),
          proof.challengeId,
          proof.factorId,
          "reviewed_explicit_calendar_month",
        ]);
        if (changed.rows.length !== 1) throw new Error("Billing receipt missing.");
        const receipt = parse(changed.rows[0].reply);
        if (!billingReceiptMatches(before, receipt, mutation))
          throw new Error("Exact billing receipt mismatch.");
        reply = receipt;
      }
    }
    requireVerifiedStaffIdentity(identity);
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Billing COMMIT unconfirmed.");
    if (!mutation) requireVerifiedStaffIdentity(identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !commitAttempted &&
      [
        "22023",
        "22P02",
        "22003",
        "22007",
        "22008",
        "54000",
        "42501",
        "40001",
        "23505",
        "23514",
      ].includes(code)
    ) {
      let rolledBack = false;
      try {
        rolledBack = (await client.query("ROLLBACK")).command === "ROLLBACK";
      } catch {
        /* A cancelled connection is not rollback evidence. */
      }
      if (rolledBack) return { state: "denied" };
    }
    return { state: mutation && dispatched ? "unknown" : "denied" };
  } finally {
    await client.end().catch(() => undefined);
  }
}
/** Explicit purpose-bound billing read under fresh TLS/exact catalog/live identity. No code on list, retries or activity heartbeat. */
export async function readBilling(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command: BillingReadCommand,
): Promise<BillingReply> {
  return billingReply.parse(
    await execute(config, identity, handle, billingReadCommand.parse(command)),
  );
}
/** Consumes exact own proof once; locked preread, immutable agreement/period/notice receipt validation precede acknowledged COMMIT.
 * @returns Committed/denied/unknown; an attempted write without COMMIT or known native denial plus acknowledged rollback stays unknown.
 */
export async function changeBilling(
  config: StaffRuntimeConfiguration,
  proof: BillingStepUpProof,
  command: BillingCommand,
): Promise<BillingReply> {
  const parsed = billingCommand.parse(command);
  consumeBillingStepUp(proof, parsed);
  return billingReply.parse(
    await execute(
      config,
      proof.identity,
      proof.handleDigest,
      { kind: "record", reference: parsed.reference },
      parsed,
      proof,
    ),
  );
}
/** Explicit fixed reporting/cost read; native scope, authority and bounds remain independent.
 * @param config Dedicated billing TLS/runtime configuration; the ingress also requires separate sheet review.
 * @param identity Current verified staff identity, never browser-supplied authority.
 * @param handle SHA-256 private admission handle digest.
 * @param command Strict fixed selector including date/filter/cursor where applicable.
 * @returns Bounded private report or explicit denial; no retries or external payment calls.
 */
export async function readBillingSheet(
  config: StaffRuntimeConfiguration,
  identity: VerifiedStaffIdentity,
  handle: string,
  command: BillingSheetRead,
): Promise<BillingSheetReply> {
  return billingSheetReply.parse(
    await execute(config, identity, handle, billingSheetRead.parse(command)),
  );
}
/** Appends one exact cofounder cost version; preread/receipt validation precede acknowledged COMMIT.
 * @param config Dedicated billing TLS/runtime configuration.
 * @param proof Fresh one-use own TOTP proof bound to this command.
 * @param command Actual bounded KES cost/correction, expected version and new genuine review.
 * @returns Exact committed receipt, denial after acknowledged native rollback, or unknown; never sends money.
 */
export async function changeBillingCost(
  config: StaffRuntimeConfiguration,
  proof: BillingStepUpProof,
  command: BillingCostCommand,
): Promise<BillingSheetReply> {
  const parsed = billingCostCommand.parse(command);
  consumeBillingStepUp(proof, parsed);
  return billingSheetReply.parse(
    await execute(
      config,
      proof.identity,
      proof.handleDigest,
      { kind: "cost_record", id: parsed.id },
      parsed,
      proof,
    ),
  );
}
