import { checkServerIdentity } from "node:tls";
import { Client } from "pg";
import {
  customerCommand,
  customerReply,
  type CustomerCommand,
  type CustomerReply,
} from "../contracts/customer.js";
import type { CustomerConfiguration } from "../security/customer-configuration.js";
import { requireCustomerIdentity, type CustomerIdentity } from "../security/customer-identity.js";
import { CustomerDenied, CustomerOutcomeUnknown } from "../security/http.js";
import { customerAuthorityCheck } from "./customer-authority.js";

// Literal SQL only. The caller cannot supply a function, table, role or SQL fragment.
function operationSql(command: CustomerCommand): string {
  switch (command.kind) {
    case "read":
      return "SELECT app_private.customer_read($1::text) AS data";
    case "onboard":
      return "SELECT app_private.customer_onboard($1::text) AS data";
    case "profile":
      return "SELECT app_private.customer_profile($1::text) AS data";
    case "accept_terms":
      return "SELECT app_private.customer_accept_terms($1::text) AS data";
    case "consent":
      return "SELECT app_private.customer_consent($1::text) AS data";
    case "support":
      return "SELECT app_private.customer_support($1::text) AS data";
    case "rights":
      return "SELECT app_private.customer_rights($1::text) AS data";
    case "revoke_all":
      return "SELECT app_private.customer_revoke_all($1::text) AS data";
  }
}
export const customerReplyByteLimit = 1048576;

/** One fresh READ COMMITTED connection/context/consumer, so serialized closure is visible to the next operation.
 * Redis and provider work must stay outside this transaction. Failed COMMIT stays unknown under the existing protocol.
 */
export async function runCustomerOperation(
  configuration: CustomerConfiguration,
  request: Request,
  identity: CustomerIdentity,
  candidate: CustomerCommand,
): Promise<CustomerReply> {
  requireCustomerIdentity(request, identity);
  const command = customerCommand.parse(candidate),
    payload = JSON.stringify(command);
  if (Buffer.byteLength(payload, "utf8") > 16384) throw new CustomerDenied(413);
  const url = new URL(configuration.databaseUrl);
  const client = new Client({
    host: configuration.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    application_name: "stratum-customer-operation",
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
  client.on("error", () => undefined); // Driver errors can contain credentials/SQL values. Never log them.
  const cancel = () => {
    void client.end().catch(() => undefined);
  };
  request.signal.addEventListener("abort", cancel, { once: true });
  let commitStarted = false,
    acknowledged = false;
  try {
    requireCustomerIdentity(request, identity);
    await client.connect();
    requireCustomerIdentity(request, identity);
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    requireCustomerIdentity(request, identity);
    await client.query("SET LOCAL ROLE stratum_customer");
    requireCustomerIdentity(request, identity);
    const authority = await client.query<{ allowed: boolean }>(customerAuthorityCheck);
    requireCustomerIdentity(request, identity);
    if (authority.rows.length !== 1 || authority.rows[0]?.allowed !== true)
      throw new CustomerDenied();
    let digest: string | null = null;
    if (command.kind !== "read") {
      const hashed = await client.query<{ digest: string }>(
        "SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(($1::jsonb)::text,'UTF8')),'hex') AS digest",
        [payload],
      );
      requireCustomerIdentity(request, identity);
      if (hashed.rows.length !== 1 || !/^[a-f0-9]{64}$/.test(hashed.rows[0]?.digest ?? ""))
        throw new CustomerDenied();
      digest = hashed.rows[0]!.digest;
    }
    await client.query(
      "SELECT app_private.begin_customer_operation($1::uuid,$2::uuid,$3::text,$4::timestamptz,$5::text,$6::uuid,$7::text)",
      [
        identity.userId,
        identity.sessionId,
        identity.email,
        new Date(identity.expiresAt),
        command.kind,
        command.kind === "read" ? null : command.requestId,
        digest,
      ],
    );
    requireCustomerIdentity(request, identity);
    // MATERIALIZED executes the single consumer once and bounds transfer before the pg JSON parser.
    const result = await client.query<{ reply: string | null; page_digest: string | null }>(
      `WITH consumed AS MATERIALIZED (${operationSql(command)})
       SELECT CASE WHEN pg_catalog.octet_length(data::text) <= ${customerReplyByteLimit}
         THEN data::text ELSE NULL END AS reply,
         CASE WHEN data->>'state'='rights_delivery' AND data->'page'<>'null'::jsonb
           THEN pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((data->'page')::text,'UTF8')),'hex') ELSE NULL END AS page_digest FROM consumed`,
      [payload],
    );
    requireCustomerIdentity(request, identity);
    const text = result.rows[0]?.reply;
    if (
      result.rows.length !== 1 ||
      typeof text !== "string" ||
      Buffer.byteLength(text) > customerReplyByteLimit
    )
      throw new CustomerDenied();
    const reply = customerReply.parse(JSON.parse(text));
    if (command.kind === "read") {
      if (
        reply.state === "rights_delivery" &&
        (reply.release?.pageDigest ?? null) !== result.rows[0].page_digest
      )
        throw new CustomerDenied();
      if (
        command.rightsDelivery
          ? reply.state !== "rights_delivery" ||
            reply.id.toLowerCase() !== command.rightsDelivery.id.toLowerCase() ||
            (command.rightsDelivery.after !== null &&
              reply.release?.id.toLowerCase() === command.rightsDelivery.after.toLowerCase())
          : command.thread
            ? reply.state !== "thread" ||
              reply.id.toLowerCase() !== command.thread.id.toLowerCase() ||
              reply.entries.some(
                (entry) => entry.id.toLowerCase() === command.thread!.after?.toLowerCase(),
              )
            : command.history
              ? reply.state !== "history" ||
                reply.scope !== command.history.scope ||
                reply.entries.some(
                  (entry) => entry.id.toLowerCase() === command.history!.after?.toLowerCase(),
                )
              : reply.state !== "account"
      )
        throw new CustomerDenied();
    } else if (reply.state !== "committed" || reply.operation !== command.kind)
      throw new CustomerDenied();
    requireCustomerIdentity(request, identity);
    commitStarted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT") throw new CustomerOutcomeUnknown(command.kind);
    acknowledged = true;
    // Do not discard an acknowledged mutation because connection cleanup outlives the token.
    if (command.kind === "read") requireCustomerIdentity(request, identity);
    return reply;
  } catch (error) {
    if (commitStarted && !acknowledged && command.kind !== "read")
      throw new CustomerOutcomeUnknown(command.kind);
    if (error instanceof CustomerDenied) throw error;
    // Only fixed conflict classification; no driver message/detail/SQL/parameters escape.
    if (
      !commitStarted &&
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "40001"
    )
      throw new CustomerDenied(409);
    throw new CustomerDenied();
  } finally {
    request.signal.removeEventListener("abort", cancel);
    // Disconnecting an uncommitted transaction rolls it back. Never reuse authority-bearing clients.
    await client.end().catch(() => undefined);
  }
}
