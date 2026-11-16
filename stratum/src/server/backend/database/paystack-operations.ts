import "server-only";
import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import { paymentCustomerAuthorityCheck } from "./payment-customer-authority";
import {
  paystackExpectation,
  paystackSuccess,
  paystackCheckoutUrl,
  type PaystackSuccess,
} from "../paystack-provider";
import { checkoutReply, type CheckoutCommand } from "../contracts/checkout";
import type {
  PaystackCheckoutConfiguration,
  PaystackWebhookConfiguration,
} from "../security/paystack-configuration";
import { requireCustomerIdentity, type CustomerIdentity } from "../security/customer-identity";
const checkoutAuthority = paymentCustomerAuthorityCheck
  .replaceAll("stratum_payment_customer", "stratum_paystack_checkout")
  .replace("count(*)=1", "count(*)=2")
  .replace(
    "p.oid<>'app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)'::regprocedure",
    "p.oid NOT IN('app_private.paystack_checkout_operation(uuid,uuid,text,timestamptz,jsonb,text,jsonb)'::regprocedure,'app_private.paystack_checkout_accept(uuid,uuid,text,timestamptz,text,uuid,text)'::regprocedure)",
  );
const webhookAuthority = paymentCustomerAuthorityCheck
  .replaceAll("stratum_payment_customer", "stratum_paystack_webhook")
  .replace("count(*)=1", "count(*)=2")
  .replace(
    "p.oid<>'app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)'::regprocedure",
    "p.oid NOT IN('app_private.paystack_event_accept(text,text,text)'::regprocedure,'app_private.paystack_event_verify(text,jsonb)'::regprocedure)",
  );
type Configuration = Pick<
  PaystackWebhookConfiguration,
  "databaseUrl" | "databaseCa" | "databaseHostname"
>;
const denied = { state: "denied" } as const,
  unknown = { state: "unknown" } as const;
async function execute<T>(
  configuration: Configuration,
  request: Request,
  role: "stratum_paystack_checkout" | "stratum_paystack_webhook",
  sql: string,
  values: unknown[],
  schema: z.ZodType<T>,
  live: () => void = () => undefined,
): Promise<T | typeof denied | typeof unknown> {
  const fresh = () => {
    if (request.signal.aborted) throw new Error("Provider operation interrupted.");
    live();
  };
  const url = new URL(configuration.databaseUrl),
    client = new Client({
      host: configuration.databaseHostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      options: "",
      application_name: role,
      ssl: {
        ca: configuration.databaseCa,
        rejectUnauthorized: true,
        checkServerIdentity: (_host, certificate) =>
          checkServerIdentity(configuration.databaseHostname, certificate),
      },
      sslnegotiation: "postgres",
      connectionTimeoutMillis: 5000,
      query_timeout: 6000,
      statement_timeout: 5000,
      lock_timeout: 2000,
      idle_in_transaction_session_timeout: 5000,
    });
  client.on("error", () => undefined);
  const abort = () => {
    void client.end().catch(() => undefined);
  };
  request.signal.addEventListener("abort", abort, { once: true });
  let dispatched = false,
    committing = false;
  try {
    fresh();
    await client.connect();
    fresh();
    await client.query("BEGIN");
    await client.query(
      role === "stratum_paystack_checkout"
        ? "SET LOCAL ROLE stratum_paystack_checkout"
        : "SET LOCAL ROLE stratum_paystack_webhook",
    );
    const authority = await client.query<{ allowed: boolean }>(
      role === "stratum_paystack_checkout" ? checkoutAuthority : webhookAuthority,
    );
    if (authority.rows.length !== 1 || authority.rows[0]?.allowed !== true)
      throw new Error("Exact provider catalog denied.");
    fresh();
    dispatched = true;
    const result = await client.query<{ reply: unknown }>(sql, values),
      raw = result.rows[0]?.reply;
    if (result.rows.length !== 1 || typeof raw !== "string" || Buffer.byteLength(raw) > 8192)
      throw new Error("Provider receipt unavailable.");
    const reply = schema.parse(JSON.parse(raw));
    fresh();
    committing = true;
    if ((await client.query("COMMIT")).command !== "COMMIT")
      throw new Error("Provider evidence COMMIT unconfirmed.");
    // Acknowledged mutations survive subsequent identity cancellation. Callers recheck before network/disclosure.
    return reply;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    if (
      !committing &&
      ["22023", "22P02", "42501", "40001", "23505", "23514", "54000"].includes(code)
    )
      return denied;
    return dispatched ? unknown : denied;
  } finally {
    request.signal.removeEventListener("abort", abort);
    await client.end().catch(() => undefined);
  }
}
const bounded = (
  expression: string,
) => `WITH consumed AS MATERIALIZED (SELECT ${expression} AS data)
 SELECT CASE WHEN pg_catalog.octet_length(data::text)<=8192 THEN data::text ELSE NULL END AS reply FROM consumed`;
/** Commits one owned attempt/verification intent, or reads an existing link; only a fresh initialization claim permits POST. */
export function claimPaystackCheckout(
  config: PaystackCheckoutConfiguration,
  request: Request,
  identity: CustomerIdentity,
  command: CheckoutCommand,
) {
  const claimed = z
    .strictObject({
      state: z.literal("claimed"),
      reference: z.literal(command.reference),
      requestId: z.literal(command.requestId),
      expected: paystackExpectation,
    })
    .refine(
      (value) =>
        value.expected.domain === config.domain &&
        value.expected.email === identity.email &&
        JSON.stringify(value.expected.channels) === JSON.stringify(config.channels),
    );
  const verification = z
    .strictObject({
      state: z.literal("verification_ready"),
      reference: z.literal(command.reference),
      requestId: z.literal(command.requestId),
      expected: paystackExpectation,
    })
    .refine(
      (value) => command.kind === "paystack_verify" && value.expected.domain === config.domain,
    );
  const retained = checkoutReply.options[1].refine(
    (value) =>
      value.reference === command.reference &&
      value.requestId === command.requestId &&
      command.kind !== "paystack_verify",
  );
  return execute(
    config,
    request,
    "stratum_paystack_checkout",
    bounded(
      "app_private.paystack_checkout_operation($1::uuid,$2::uuid,$3::text,$4::timestamptz,$5::jsonb,$6::text,$7::jsonb)",
    ),
    [
      identity.userId,
      identity.sessionId,
      identity.email,
      new Date(identity.expiresAt),
      JSON.stringify(command),
      config.domain,
      JSON.stringify(config.channels),
    ],
    z.union([claimed.refine(() => command.kind === "paystack_initialize"), retained, verification]),
    () => requireCustomerIdentity(request, identity),
  );
}
/** Commits only the matching fixed checkout acknowledgement. Failure stays unknown and cannot trigger another initialize. */
export function acceptPaystackCheckout(
  config: PaystackCheckoutConfiguration,
  request: Request,
  identity: CustomerIdentity,
  command: CheckoutCommand,
  checkoutUrl: string,
) {
  if (command.kind !== "paystack_initialize")
    throw new Error("Initialization acknowledgement purpose denied.");
  paystackCheckoutUrl.parse(checkoutUrl);
  const schema = checkoutReply.options[0].refine(
    (value) =>
      value.reference === command.reference &&
      value.requestId === command.requestId &&
      value.checkoutUrl === checkoutUrl,
  );
  return execute(
    config,
    request,
    "stratum_paystack_checkout",
    bounded(
      "app_private.paystack_checkout_accept($1::uuid,$2::uuid,$3::text,$4::timestamptz,$5::text,$6::uuid,$7::text)",
    ),
    [
      identity.userId,
      identity.sessionId,
      identity.email,
      new Date(identity.expiresAt),
      command.reference,
      command.requestId,
      checkoutUrl,
    ],
    schema,
    () => requireCustomerIdentity(request, identity),
  );
}
/** Retains minimal independently verified success for the same owned verification intent. No charge or period activation.
 * @param config Isolated checkout SQL/provider configuration; no staff or mail authority.
 * @param request Same invocation lifetime.
 * @param identity Same-request verified customer identity.
 * @param command Exact previously committed paystack_verify selection.
 * @param evidence Independent fixed-provider GET result, never browser input.
 * @returns Matching owned retained/unknown/denied receipt only after native COMMIT; ambiguity cannot initialize again.
 */
export function acceptOwnedPaystackSuccess(
  config: PaystackCheckoutConfiguration,
  request: Request,
  identity: CustomerIdentity,
  command: CheckoutCommand,
  evidence: PaystackSuccess,
) {
  if (command.kind !== "paystack_verify") throw new Error("Owned verification purpose denied.");
  const schema = checkoutReply.options[1].refine(
    (value) =>
      value.reference === command.reference &&
      value.requestId === command.requestId &&
      value.providerState === "verified_transfer" &&
      value.checkoutUrl === null,
  );
  return execute(
    config,
    request,
    "stratum_paystack_checkout",
    bounded(
      "app_private.paystack_checkout_accept($1::uuid,$2::uuid,$3::text,$4::timestamptz,$5::text,$6::uuid,$7::text)",
    ),
    [
      identity.userId,
      identity.sessionId,
      identity.email,
      new Date(identity.expiresAt),
      command.reference,
      command.requestId,
      JSON.stringify(paystackSuccess.parse(evidence)),
    ],
    schema,
    () => requireCustomerIdentity(request, identity),
  );
}
/** Retains a signature-authenticated digest before acknowledgment. Expected facts originate only in native immutable attempt state. */
export function acceptPaystackEvent(
  config: PaystackWebhookConfiguration,
  request: Request,
  reference: string,
  digest: string,
) {
  const schema = z
    .strictObject({
      state: z.literal("event_retained"),
      digest: z.literal(digest),
      verified: z.boolean(),
      expected: paystackExpectation,
    })
    .refine(
      (value) => value.expected.reference === reference && value.expected.domain === config.domain,
    );
  return execute(
    config,
    request,
    "stratum_paystack_webhook",
    bounded("app_private.paystack_event_accept($1::text,$2::text,$3::text)"),
    [reference, digest, config.domain],
    schema,
  );
}
/** Commits independently verified exact provider transfer evidence, never subscription activation or a charge/retry. */
export function recordPaystackSuccess(
  config: PaystackWebhookConfiguration,
  request: Request,
  digest: string,
  evidence: PaystackSuccess,
) {
  const schema = z.strictObject({
    state: z.literal("transfer_verified"),
    digest: z.literal(digest),
    activation: z.literal("not_recorded"),
  });
  return execute(
    config,
    request,
    "stratum_paystack_webhook",
    bounded("app_private.paystack_event_verify($1::text,$2::jsonb)"),
    [digest, JSON.stringify(paystackSuccess.parse(evidence))],
    schema,
  );
}
