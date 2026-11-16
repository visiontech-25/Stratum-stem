import { checkServerIdentity } from "node:tls";
import { Client } from "pg";
import {
  paymentCommand,
  validatePaymentReply,
  type PaymentCommand,
  type PaymentReply,
} from "../contracts/payment.js";
import type { PaymentCustomerConfiguration } from "../security/payment-customer-configuration.js";
import { requireCustomerIdentity, type CustomerIdentity } from "../security/customer-identity.js";
import { CustomerDenied } from "../security/http.js";
import { paymentCustomerAuthorityCheck } from "./payment-customer-authority.js";

/** Fresh READ COMMITTED/verified-TLS exact-catalog owned obligation operation, never payment confirmation.
 * Native closure fences new service/email grants while preserving owned reads and account-only notice withdrawal.
 * @param configuration Restricted customer-payment login; reviewed policy resolves exclusively in native SQL.
 * @param request Same request used to verify the identity; cancellation is not rollback evidence.
 * @param identity Live signed/provider-verified customer identity.
 * @param candidate Exact owned read/create/code/untouched-close/renew/receipt-choice or separate reminder read/choice command;
 * amount, ownership, current eligibility and separately versioned permission resolve natively.
 * @returns Strict native receipt only after acknowledged COMMIT; lost mutation outcomes are unknown. Both reads require
 * current request identity after COMMIT; a read failure never fabricates mutation uncertainty.
 * No retry, provider call or connection pool. Driver diagnostics never escape.
 */
export async function runPaymentCustomerOperation(
  configuration: PaymentCustomerConfiguration,
  request: Request,
  identity: CustomerIdentity,
  candidate: PaymentCommand,
): Promise<PaymentReply> {
  requireCustomerIdentity(request, identity);
  const command = paymentCommand.parse(candidate),
    payload = JSON.stringify(command);
  if (
    (command.kind === "payment_reminder_read" || command.kind === "payment_reminder_preference") &&
    !configuration.remindersReviewed
  )
    throw new CustomerDenied(503);
  if (Buffer.byteLength(payload) > 2048) throw new CustomerDenied(413);
  const url = new URL(configuration.databaseUrl);
  const client = new Client({
    host: configuration.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    application_name: "stratum-payment-customer",
    options: "",
    ssl: {
      ca: configuration.databaseCa,
      rejectUnauthorized: true,
      checkServerIdentity: (_hostname, certificate) =>
        checkServerIdentity(configuration.databaseHostname, certificate),
    },
    sslnegotiation: "postgres",
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  client.on("error", () => undefined);
  const cancel = () => {
    void client.end().catch(() => undefined);
  };
  request.signal.addEventListener("abort", cancel, { once: true });
  let dispatched = false;
  try {
    requireCustomerIdentity(request, identity);
    await client.connect();
    requireCustomerIdentity(request, identity);
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL ROLE stratum_payment_customer");
    requireCustomerIdentity(request, identity);
    const authority = await client.query<{ allowed: boolean }>(paymentCustomerAuthorityCheck);
    if (authority.rows.length !== 1 || authority.rows[0]?.allowed !== true)
      throw new CustomerDenied();
    requireCustomerIdentity(request, identity);
    dispatched = true;
    const result = await client.query<{ reply: string | null }>(
      `WITH consumed AS MATERIALIZED (
      SELECT app_private.payment_customer_operation($1::uuid,$2::uuid,$3::text,$4::timestamptz,$5::jsonb,$6::jsonb) AS data)
      SELECT CASE WHEN pg_catalog.octet_length(data::text)<=1048576 THEN data::text ELSE NULL END AS reply FROM consumed`,
      [
        identity.userId,
        identity.sessionId,
        identity.email,
        new Date(identity.expiresAt),
        payload,
        "{}",
      ],
    );
    requireCustomerIdentity(request, identity);
    const text = result.rows[0]?.reply;
    if (result.rows.length !== 1 || typeof text !== "string" || Buffer.byteLength(text) > 1048576)
      throw new CustomerDenied();
    const reply = validatePaymentReply(200, JSON.parse(text), command);
    if (reply.state === "denied" || reply.state === "unknown") throw new CustomerDenied();
    requireCustomerIdentity(request, identity);
    if ((await client.query("COMMIT")).command !== "COMMIT") throw new Error();
    if (command.kind === "payment_read" || command.kind === "payment_reminder_read")
      requireCustomerIdentity(request, identity);
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !request.signal.aborted &&
      ["22023", "22P02", "22003", "42501", "40001", "23505", "23514", "54000"].includes(code)
    ) {
      let rolledBack = false;
      try {
        rolledBack = (await client.query("ROLLBACK")).command === "ROLLBACK";
      } catch {
        /* No acknowledgement is not rollback evidence. */
      }
      if (rolledBack) throw new CustomerDenied(["40001", "23505"].includes(code) ? 409 : 503);
    }
    if (dispatched && command.kind !== "payment_read" && command.kind !== "payment_reminder_read")
      return { state: "unknown", operation: command.kind };
    if (error instanceof CustomerDenied) throw error;
    throw new CustomerDenied();
  } finally {
    request.signal.removeEventListener("abort", cancel);
    await client.end().catch(() => undefined);
  }
}
