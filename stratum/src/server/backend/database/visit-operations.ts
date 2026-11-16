import { Client } from "pg";
import { checkServerIdentity } from "node:tls";
import { healthProbeAuthoritySql } from "./health-probe-authority";
import { visitEvent, visitReceipt, type VisitEvent } from "../contracts/visit";
import type { VisitConfiguration } from "../security/visit-configuration";

// Identical one-writer inventory, with its own capability/signature. No health permission is inherited.
const authority = healthProbeAuthoritySql
  .replaceAll("stratum_health_probe", "stratum_visit_ingest")
  .replaceAll("health_probe_record(jsonb)", "visit_record(jsonb)");

/** Records one consented observation on a fresh TLS/READ COMMITTED connection with exactly one writer capability.
 * @param configuration Reviewed isolated server values; no provider or customer session.
 * @param event Minimal six-field observation; native policy/freshness/rate/deduplication bounds remain authoritative.
 * @param signal Request lifetime; abort destroys the connection and never authorizes retry.
 * @returns Matching native receipt after acknowledged COMMIT; throws for denial or an unknown commit outcome.
 */
export async function recordVisit(
  configuration: VisitConfiguration,
  event: VisitEvent,
  signal: AbortSignal,
) {
  const parsed = visitEvent.parse(event),
    payload = JSON.stringify(parsed),
    url = new URL(configuration.databaseUrl);
  if (
    Buffer.byteLength(payload, "utf8") > 2048 ||
    parsed.privacyDigest !== configuration.privacyDigest ||
    signal.aborted
  )
    throw new Error("Optional visit unavailable.");
  const client = new Client({
    host: configuration.databaseHostname,
    port: Number(url.port || 5432),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    options: "",
    application_name: "stratum-visit-writer",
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
  client.on("error", () => undefined); // Driver errors can include secrets; never log them.
  const cancel = () => {
    void client.end().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) throw new Error("Visit interrupted.");
    await client.connect();
    if (signal.aborted) throw new Error("Visit interrupted.");
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL ROLE stratum_visit_ingest");
    const inventory = await client.query<{ allowed: boolean }>(authority);
    if (signal.aborted || inventory.rows.length !== 1 || inventory.rows[0].allowed !== true)
      throw new Error("Visit authority unavailable.");
    const result = await client.query<{ reply: unknown }>(
      `WITH consumed AS MATERIALIZED (SELECT app_private.visit_record($1::jsonb) AS data)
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
      throw new Error("Visit receipt unavailable.");
    const receipt = visitReceipt.parse(JSON.parse(raw));
    if (receipt.eventId !== parsed.eventId) throw new Error("Visit receipt mismatch.");
    const committed = await client.query("COMMIT");
    if (committed.command !== "COMMIT" || signal.aborted)
      throw new Error("Visit commit unconfirmed.");
    return receipt;
  } finally {
    signal.removeEventListener("abort", cancel);
    await client.end().catch(() => undefined); // Cleanup cannot acknowledge a commit.
  }
}
