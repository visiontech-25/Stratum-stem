import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  billingDeliveryEvidence,
  billingDeliveryReceipt,
  type BillingDeliveryEvidence,
} from "../contracts/billing-delivery";
import { paymentCustomerAuthorityCheck } from "./payment-customer-authority";
import type { BillingEvidenceConfiguration } from "../security/billing-evidence-configuration";

const authority = paymentCustomerAuthorityCheck
  .replaceAll("stratum_payment_customer", "stratum_billing_evidence")
  .replace(
    "app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)",
    "app_private.billing_notice_evidence(jsonb)",
  );
const strength = {
  provider_accepted: 0,
  provider_delivered: 1,
  failed: 2,
  bounced: 3,
  complained: 4,
} as const;
/** Retains one exact authenticated callback through the evidence-only native function and acknowledged COMMIT.
 * @param config Reviewed isolated evidence capability/TLS configuration, never sender/API authority.
 * @param request Incoming callback; cancellation destroys this fresh bounded connection.
 * @param candidate Minimal original-attempt-bound evidence; no contact, raw payload or send instruction.
 * @returns Matching durable receipt, denied after acknowledged native rollback, or unknown on an ambiguous attempted write.
 * @remarks No retry or domain-table read. Native deduplication may return an already stronger retained outcome.
 */
export async function recordBillingEvidence(
  config: BillingEvidenceConfiguration,
  request: Request,
  candidate: BillingDeliveryEvidence,
) {
  const evidence = billingDeliveryEvidence.parse(candidate),
    url = new URL(config.databaseUrl);
  const fresh = () => {
    if (request.signal.aborted) throw new Error("Billing evidence interrupted.");
  };
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-billing-evidence",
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
  let dispatched = false;
  const abort = () => {
    void client.end().catch(() => undefined);
  };
  request.signal.addEventListener("abort", abort, { once: true });
  try {
    fresh();
    await client.connect();
    fresh();
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE stratum_billing_evidence");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0].allowed !== true)
      throw new Error("Billing evidence catalog denied.");
    fresh();
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(
      `WITH consumed AS MATERIALIZED (SELECT app_private.billing_notice_evidence($1::jsonb) AS data)
      SELECT CASE WHEN pg_catalog.octet_length(data::text)<=4096 THEN data::text ELSE NULL END AS reply FROM consumed`,
      [JSON.stringify(evidence)],
    );
    const raw = result.rows[0]?.reply;
    if (
      result.rows.length !== 1 ||
      typeof raw !== "string" ||
      Buffer.byteLength(raw, "utf8") > 4096
    )
      throw new Error("Billing evidence unavailable.");
    const reply = billingDeliveryReceipt.parse(JSON.parse(raw));
    if (
      reply.reference !== evidence.reference ||
      reply.attemptId !== evidence.attemptId ||
      strength[reply.delivery] < strength[evidence.kind]
    )
      throw new Error("Mismatched billing evidence.");
    fresh();
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Billing evidence COMMIT unconfirmed.");
    // This receipt is durable even if the invocation is cancelled after its acknowledged COMMIT.
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !request.signal.aborted &&
      ["22023", "22P02", "22003", "42501", "40001", "23505", "23514", "54000"].includes(code)
    ) {
      try {
        const rollback = await client.query("ROLLBACK");
        if (rollback.command === "ROLLBACK") return { state: "denied" } as const;
      } catch {
        /* Cancellation is not rollback evidence. */
      }
    }
    return { state: dispatched ? "unknown" : "denied" } as const;
  } finally {
    request.signal.removeEventListener("abort", abort);
    await client.end().catch(() => undefined);
  }
}
