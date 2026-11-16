import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import { paymentReference } from "../contracts/payment";
import { paymentCustomerAuthorityCheck } from "./payment-customer-authority";
import type { BillingDeliveryConfiguration } from "../security/billing-delivery-configuration";
const authority = paymentCustomerAuthorityCheck
  .replaceAll("stratum_payment_customer", "stratum_billing_delivery")
  .replace("count(*)=1", "count(*)=2")
  .replace(
    "p.oid<>'app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)'::regprocedure",
    "p.oid NOT IN('app_private.billing_notice_claim(text,uuid)'::regprocedure,'app_private.billing_notice_accept(text,uuid,uuid)'::regprocedure)",
  );
const instant = z.string().datetime({ offset: true });
const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const claim = z
  .strictObject({
    state: z.literal("claimed"),
    reference: paymentReference,
    attemptId: id,
    email: z.string().email().max(254),
    decision: z.enum(["confirmed", "rejected"]),
    amountMinor: z.number().int().min(1).max(100000000),
    currency: z.literal("KES"),
    periodStartsAt: instant.nullable(),
    periodEndsAt: instant.nullable(),
  })
  .refine((value) =>
    value.decision === "confirmed"
      ? value.periodStartsAt !== null &&
        value.periodEndsAt !== null &&
        Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt)
      : value.periodStartsAt === null && value.periodEndsAt === null,
  );
const reminderPeriod = {
  reference: paymentReference,
  attemptId: id,
  periodStartsAt: instant,
  periodEndsAt: instant,
  expiresAt: instant,
};
const reminderClaim = z
  .strictObject({ state: z.literal("reminder_claimed"), ...reminderPeriod })
  .refine(
    (value) =>
      Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt) &&
      Date.parse(value.expiresAt) === Date.parse(value.periodEndsAt) + 604800000,
  );
const reminderReady = z
  .strictObject({
    state: z.literal("reminder_ready"),
    ...reminderPeriod,
    email: z
      .string()
      .email()
      .max(254)
      .regex(/^[\x21-\x7e]+$/),
    timezone: z.string().min(1).max(80),
  })
  .refine(
    (value) =>
      Date.parse(value.periodEndsAt) > Date.parse(value.periodStartsAt) &&
      Date.parse(value.expiresAt) === Date.parse(value.periodEndsAt) + 604800000,
  );
const accepted = z.strictObject({
  state: z.literal("evidence_recorded"),
  reference: paymentReference,
  attemptId: id,
  delivery: z.literal("provider_accepted"),
});
async function execute<T>(
  config: BillingDeliveryConfiguration,
  request: Request,
  sql: string,
  values: unknown[],
  schema: z.ZodType<T>,
) {
  const fresh = () => {
    if (request.signal.aborted) throw new Error("Billing delivery interrupted.");
  };
  const url = new URL(config.databaseUrl);
  const client = new Client({
    host: config.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-billing-delivery",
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
    // A waiter must see a committed customer closure before a new reminder dispatch release.
    fresh();
    await client.connect();
    fresh();
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL ROLE stratum_billing_delivery");
    const check = await client.query<{ allowed: boolean }>(authority);
    if (check.rows.length !== 1 || check.rows[0]?.allowed !== true)
      throw new Error("Billing sender catalog denied.");
    fresh();
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(sql, values);
    const raw = result.rows[0]?.reply;
    if (
      result.rows.length !== 1 ||
      typeof raw !== "string" ||
      Buffer.byteLength(raw, "utf8") > 4096
    )
      throw new Error("Billing evidence unavailable.");
    const reply = schema.parse(JSON.parse(raw));
    fresh();
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new Error("Billing delivery COMMIT unconfirmed.");
    // A late abort must not erase acknowledged durable evidence. The sender separately checks before network dispatch.
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !request.signal.aborted &&
      ["22023", "22P02", "22003", "42501", "40001", "23505", "23514", "54000"].includes(code)
    ) {
      try {
        if ((await client.query("ROLLBACK")).command === "ROLLBACK")
          return { state: "denied" } as const;
      } catch {
        /* A connection loss is not acknowledged rollback. */
      }
    }
    return { state: dispatched ? "unknown" : "denied" } as const;
  } finally {
    request.signal.removeEventListener("abort", abort);
    await client.end().catch(() => undefined);
  }
}
/** Claims one exact receipt and native recipient through verified TLS and the fixed sender catalog.
 * @param config Reviewed sender-only configuration; reminder availability cannot authorize a receipt.
 * @param request Same bounded invocation; cancellation is not rollback evidence.
 * @param reference Canonical nonauthorizing owned-payment selector.
 * @param attemptId Fresh canonical UUID; a retained attempt is never reusable for sending.
 * @returns Matching receipt claim after acknowledged COMMIT, denied after acknowledged native rollback, or unknown.
 * @remarks No provider network occurs in this transaction. A failed or unknown claim cannot send.
 */
export function claimBillingNotice(
  config: BillingDeliveryConfiguration,
  request: Request,
  reference: string,
  attemptId: string,
) {
  paymentReference.parse(reference);
  id.parse(attemptId);
  return execute(
    config,
    request,
    `WITH consumed AS MATERIALIZED (SELECT app_private.billing_notice_claim($1::text,$2::uuid) AS data)
    SELECT CASE WHEN pg_catalog.octet_length(data::text)<=4096 THEN data::text ELSE NULL END AS reply FROM consumed`,
    [reference, attemptId],
    claim.refine((value) => value.reference === reference && value.attemptId === attemptId),
  );
}
/** Reserves at most one native eligible period-ended reminder, without a caller-selected customer or obligation.
 * @param config Existing isolated sender configuration with separate reminder reviews enabled.
 * @param request Bounded reviewed platform invocation; no customer identity is fabricated.
 * @param attemptId Fresh canonical UUID for this single reservation.
 * @returns Minimal reminder reservation or skipped only after acknowledged COMMIT; otherwise denied/unknown.
 * @remarks The fixed sentinel is internal, never an HTTP command. This claim exposes no recipient and cannot send;
 * a separate one-use dispatch release rechecks the current native choice and eligibility. No retry or queue loop.
 */
export async function claimBillingReminder(
  config: BillingDeliveryConfiguration,
  request: Request,
  attemptId: string,
) {
  if (!config.remindersReviewed) return { state: "denied" } as const;
  id.parse(attemptId);
  return execute(
    config,
    request,
    `WITH consumed AS MATERIALIZED (SELECT app_private.billing_notice_claim($1::text,$2::uuid) AS data)
    SELECT CASE WHEN pg_catalog.octet_length(data::text)<=4096 THEN data::text ELSE NULL END AS reply FROM consumed`,
    ["monthly-reminders", attemptId],
    z.union([
      z.strictObject({ state: z.literal("skipped") }),
      reminderClaim.refine((value) => value.attemptId === attemptId),
    ]),
  );
}
/** Consumes one retained reminder's dispatch release after its reservation COMMIT.
 * @param config Existing sender capability with independent reminder reviews; not customer/receipt consent.
 * @param request Same bounded platform invocation, still current before sending.
 * @param candidate Exact acknowledged native reservation; all period/expiry/reference/attempt fields must correspond.
 * @returns Current native recipient and fixed reminder period only after acknowledged release COMMIT, or denied/unknown.
 * @remarks This cannot select another customer, alter a period, reopen an attempt or resend. Missing acknowledgement never sends.
 */
export async function readyBillingReminder(
  config: BillingDeliveryConfiguration,
  request: Request,
  candidate: z.infer<typeof reminderClaim>,
) {
  if (!config.remindersReviewed) return { state: "denied" } as const;
  const retained = reminderClaim.parse(candidate);
  return execute(
    config,
    request,
    `WITH consumed AS MATERIALIZED (SELECT app_private.billing_notice_claim($1::text,$2::uuid) AS data)
    SELECT CASE WHEN pg_catalog.octet_length(data::text)<=4096 THEN data::text ELSE NULL END AS reply FROM consumed`,
    [retained.reference, retained.attemptId],
    reminderReady.refine(
      (value) =>
        value.reference === retained.reference &&
        value.attemptId === retained.attemptId &&
        value.periodStartsAt === retained.periodStartsAt &&
        value.periodEndsAt === retained.periodEndsAt &&
        value.expiresAt === retained.expiresAt,
    ),
  );
}
/** Records the exact Brevo message-ID UUID binding only; it is not a provider-issued UUID or destination delivery.
 * @param config Existing isolated billing sender capability.
 * @param request Same bounded invocation; acknowledged evidence survives a late abort.
 * @param reference Exact native claimed payment selector, never recipient routing.
 * @param attemptId Exact committed receipt or reminder attempt UUID.
 * @param providerId Canonical message-ID binding computed after a bounded matching Brevo201 response.
 * @returns Corresponding provider-accepted receipt after acknowledged COMMIT, or denied/unknown.
 * @remarks Native globally unique attempts route separate histories. Callback evidence never permits resend.
 */
export function acceptBillingNotice(
  config: BillingDeliveryConfiguration,
  request: Request,
  reference: string,
  attemptId: string,
  providerId: string,
) {
  paymentReference.parse(reference);
  id.parse(attemptId);
  id.parse(providerId);
  return execute(
    config,
    request,
    `WITH consumed AS MATERIALIZED (SELECT app_private.billing_notice_accept($1::text,$2::uuid,$3::uuid) AS data)
    SELECT CASE WHEN pg_catalog.octet_length(data::text)<=4096 THEN data::text ELSE NULL END AS reply FROM consumed`,
    [reference, attemptId, providerId],
    accepted.refine((value) => value.reference === reference && value.attemptId === attemptId),
  );
}
