import { checkServerIdentity } from "node:tls";
import { Client } from "pg";
import {
  credentialClaim,
  credentialCommand,
  credentialRecorded,
  type CredentialClaim,
  type CredentialCommand,
  type CredentialRecorded,
} from "../contracts/credentials.js";
import type { CredentialConfiguration } from "../security/credential-configuration.js";
import {
  requireCredentialIdentity,
  type CredentialIdentity,
} from "../security/credential-identity.js";
import {
  requireCredentialReceipt,
  type CredentialReceiptBinding,
} from "../security/credential-receipt.js";
import { CredentialDenied, CredentialSqlUnknown } from "../security/credential-http.js";
import { credentialAuthorityCheck } from "./credential-authority.js";

/** Runs exactly one claim or evidence receipt using fresh verified TLS and two fixed SQL functions.
 * Identity/receipt objects must belong to this request. COMMIT loss throws unknown; never a permit.
 * Secrets and permit text are excluded from SQL. Provider/Redis work remains outside transactions.
 */
export async function runCredentialOperation(
  configuration: CredentialConfiguration,
  request: Request,
  authorization: CredentialIdentity | CredentialReceiptBinding,
  input: CredentialCommand,
): Promise<CredentialClaim | CredentialRecorded> {
  const candidate = credentialCommand.parse(input);
  if (
    (candidate.kind === "recovery_password" ||
      (candidate.kind === "receipt" && candidate.operation === "recovery_password")) &&
    !configuration.recoveryReviewed
  )
    throw new CredentialDenied();
  const isReceipt = candidate.kind === "receipt";
  const fresh = () =>
    isReceipt
      ? requireCredentialReceipt(request, authorization as CredentialReceiptBinding)
      : requireCredentialIdentity(request, authorization as CredentialIdentity);
  fresh();
  const command = isReceipt
    ? {
        kind: "receipt",
        requestId: candidate.requestId,
        claimId: candidate.claimId,
        operation: candidate.operation,
        evidence: candidate.evidence,
      }
    : candidate;
  const payload = JSON.stringify(command);
  if (Buffer.byteLength(payload, "utf8") > 1024) throw new CredentialDenied(413);
  const operation = candidate.kind === "receipt" ? candidate.operation : candidate.kind;
  const url = new URL(configuration.databaseUrl);
  const client = new Client({
    host: configuration.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    application_name: "stratum-credential-operation",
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
  client.on("error", () => undefined); // Driver diagnostics can contain credentials or parameters.
  const cancel = () => {
    void client.end().catch(() => undefined);
  };
  request.signal.addEventListener("abort", cancel, { once: true });
  let commitStarted = false,
    acknowledged = false;
  try {
    fresh();
    await client.connect();
    fresh();
    await client.query("BEGIN");
    fresh();
    await client.query("SET LOCAL ROLE stratum_credentials");
    fresh();
    const authority = await client.query<{ allowed: boolean }>(credentialAuthorityCheck);
    fresh();
    if (authority.rows.length !== 1 || authority.rows[0]?.allowed !== true)
      throw new CredentialDenied();
    const sql = isReceipt
      ? "SELECT app_private.record_public_credential($1::uuid,$2::uuid,$3::timestamptz,$4::text) AS data"
      : "SELECT app_private.claim_public_credential($1::uuid,$2::uuid,$3::text,$4::timestamptz,$5::text) AS data";
    const parameters = isReceipt
      ? [authorization.userId, authorization.sessionId, new Date(authorization.expiresAt), payload]
      : [
          authorization.userId,
          authorization.sessionId,
          (authorization as CredentialIdentity).email,
          new Date(authorization.expiresAt),
          payload,
        ];
    const result = await client.query<{ reply: string | null }>(
      `WITH consumed AS MATERIALIZED (${sql})
      SELECT CASE WHEN pg_catalog.octet_length(data::text) <= 4096 THEN data::text ELSE NULL END AS reply FROM consumed`,
      parameters,
    );
    fresh();
    const text = result.rows[0]?.reply;
    if (result.rows.length !== 1 || typeof text !== "string" || Buffer.byteLength(text) > 4096)
      throw new CredentialDenied();
    const reply = isReceipt
      ? credentialRecorded.parse(JSON.parse(text))
      : credentialClaim.parse(JSON.parse(text));
    if (reply.operation !== operation || reply.requestId !== candidate.requestId)
      throw new CredentialDenied();
    if (
      reply.state === "claimed" &&
      (reply.dispatchBefore <= Date.now() ||
        reply.dispatchBefore > authorization.expiresAt ||
        reply.dispatchBefore > Date.now() + 45000 ||
        reply.sessionDenial !== (operation === "reauthenticate" ? "not_required" : "committed"))
    )
      throw new CredentialDenied();
    fresh();
    commitStarted = true;
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT")
      throw new CredentialSqlUnknown(operation, isReceipt ? "receipt" : "claim");
    acknowledged = true;
    // Preserve commitment through close/cancellation. The BFF must still enforce dispatch freshness.
    return reply;
  } catch (error) {
    if (commitStarted && !acknowledged)
      throw new CredentialSqlUnknown(operation, isReceipt ? "receipt" : "claim");
    if (error instanceof CredentialDenied) throw error;
    if (
      !commitStarted &&
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "40001"
    )
      throw new CredentialDenied(409);
    throw new CredentialDenied();
  } finally {
    request.signal.removeEventListener("abort", cancel);
    await client.end().catch(() => undefined);
  }
}
