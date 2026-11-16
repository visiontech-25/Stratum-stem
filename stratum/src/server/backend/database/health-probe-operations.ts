import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import {
  healthProbeBatch,
  healthProbeReceipt,
  type HealthProbeBatch,
} from "../contracts/health-probe";
import type { HealthProbeConfiguration } from "../security/health-probe-configuration";
import { healthProbeAuthoritySql } from "./health-probe-authority";

/** Records one exact immutable batch using the sole native writer and a fresh READ COMMITTED/TLS connection.
 * @param configuration Isolated machine writer configuration; no Auth/provider/staff capability.
 * @param batch Four strict sanitized samples with one random batch UUID; SQL enforces freshness, limits and idempotency.
 * @param signal Invocation lifetime; abort destroys the connection. Provider work must stay outside this transaction.
 * @returns Exact receipt after an acknowledged COMMIT and matching batch UUID; throws on failure/unknown outcome.
 * @remarks Never retries. Exact retained-ID reconciliation is safe; a lost COMMIT reply does not prove absence.
 */
export async function recordHealthProbe(
  configuration: HealthProbeConfiguration,
  batch: HealthProbeBatch,
  signal: AbortSignal,
) {
  const parsed = healthProbeBatch.parse(batch),
    payload = JSON.stringify(parsed);
  if (Buffer.byteLength(payload, "utf8") > 8192 || signal.aborted)
    throw new Error("Probe recording unavailable.");
  const url = new URL(configuration.databaseUrl);
  const client = new Client({
    host: configuration.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-health-probe-writer",
    ssl: {
      ca: configuration.databaseCa,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, certificate) =>
        checkServerIdentity(configuration.databaseHostname, certificate),
    },
    sslnegotiation: "postgres",
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 6000,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  client.on("error", () => undefined); // Driver errors may contain connection values; never log them.
  const cancel = () => {
    void client.end().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) throw new Error("Probe recording interrupted.");
    await client.connect();
    if (signal.aborted) throw new Error("Probe recording interrupted.");
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL ROLE stratum_health_probe");
    const authority = await client.query<{ allowed: boolean }>(healthProbeAuthoritySql);
    if (signal.aborted || authority.rows.length !== 1 || authority.rows[0].allowed !== true)
      throw new Error("Probe authority unavailable.");
    const result = await client.query<{ reply: unknown }>(
      `WITH consumed AS MATERIALIZED (SELECT app_private.health_probe_record($1::jsonb) AS data)
      SELECT CASE WHEN pg_catalog.octet_length(data::text)<=2048 THEN data::text ELSE NULL END AS reply FROM consumed`,
      [payload],
    );
    const raw = result.rows[0]?.reply;
    if (
      signal.aborted ||
      result.rows.length !== 1 ||
      typeof raw !== "string" ||
      Buffer.byteLength(raw, "utf8") > 2048
    )
      throw new Error("Probe receipt unavailable.");
    const receipt = healthProbeReceipt.parse(JSON.parse(raw));
    if (receipt.batchId !== parsed.batchId) throw new Error("Probe receipt mismatch.");
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT" || signal.aborted)
      throw new Error("Probe commit unconfirmed.");
    return receipt;
  } finally {
    signal.removeEventListener("abort", cancel);
    await client.end().catch(() => undefined); // Destruction is cleanup, never a commit acknowledgement.
  }
}
