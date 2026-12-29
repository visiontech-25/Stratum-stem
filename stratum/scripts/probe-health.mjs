/** Explicit operator health sample: node scripts/probe-health.mjs --probe [--record].
 * Reads APP_ORIGIN and PUBLIC_SITE_URL from the environment and decisions from runtime-reviews.json;
 * never loads an environment file or accepts a target URL on the command line.
 * Probes the two reviewed HTTPS origins at /api/health and separately samples
 * their trusted TLS certificates. Each check has a six-second absolute deadline.
 * Emits bounded sanitized JSON; no raw URLs, responses, certificates, headers,
 * credentials, account data or error stacks. Exit 0 means these samples passed,
 * 1 means a problem/interruption, and 2 means invocation/configuration unavailable.
 * Optional --record additionally requires separate signature/target/recording reviews and an isolated
 * HEALTH_INGEST_HMAC_KEY. It posts only the four sanitized samples once to the fixed admin endpoint.
 * A lost recording reply is unknown; retained batch ID/sample output supports operator reconciliation.
 * No scheduling, email alert, deployment or downstream readiness is implied.
 */
import { createHmac, randomUUID } from "node:crypto";
import reviews from "../src/lib/runtime-reviews.json" with { type: "json" };
import { isIP } from "node:net";
import { connect } from "node:tls";

const deadlineMs = 6000;
const certificateWarningMs = 14 * 86400000;

function origin(value) {
  if (typeof value !== "string" || value.length > 253) throw new Error("Unavailable.");
  const url = new URL(value);
  if (
    value !== url.origin ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    isIP(url.hostname) ||
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) ||
    /\.(?:localhost|local|internal|test|invalid|example)$/.test(url.hostname)
  )
    throw new Error("Unavailable.");
  return url;
}

// Only these finite categories can leave the probe; messages and stacks never do.
function errorCategory(error, signal) {
  if (signal.aborted) return "interrupted";
  const code = error && typeof error === "object" ? (error.code ?? error.cause?.code) : null;
  if (code === "CERT_HAS_EXPIRED") return "certificate_expired";
  if (code === "CERT_NOT_YET_VALID") return "certificate_not_yet_valid";
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return "certificate_hostname";
  if (
    [
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
      "SELF_SIGNED_CERT_IN_CHAIN",
    ].includes(code)
  )
    return "certificate_untrusted";
  if (error?.name === "TimeoutError" || error?.name === "AbortError" || code === "ETIMEDOUT")
    return "timeout";
  return "transport_error";
}

function sample(service, check, state, category, startedAt, extra = {}) {
  return {
    service,
    check,
    state,
    category,
    severity: state === "passed" ? "info" : state === "warning" ? "warning" : "error",
    correlationId: randomUUID(),
    observedAt: new Date().toISOString(),
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    retryState: "not_retried",
    ...extra,
  };
}

async function boundedJson(response, signal, receipt = "liveness", batchId) {
  const declared = response.headers.get("content-length");
  if (
    !response.body ||
    response.headers.get("content-type")?.split(";")[0].trim() !== "application/json" ||
    (declared !== null && (!/^\d{1,6}$/.test(declared) || Number(declared) > 1024))
  )
    throw new Error("Invalid receipt.");
  const reader = response.body.getReader();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      if (signal.aborted) throw signal.reason;
      const part = await Promise.race([reader.read(), cancelled]);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 1024) throw new Error("Invalid receipt.");
      chunks.push(part.value);
    }
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)),
    );
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid receipt.");
    if (receipt === "liveness") {
      if (
        Object.keys(value).sort().join(",") !== "check,state" ||
        value.state !== "responding" ||
        value.check !== "http_liveness"
      )
        throw new Error("Invalid receipt.");
    } else if (
      Object.keys(value).sort().join(",") !== "batchId,receivedAt,state" ||
      value.state !== "recorded" ||
      value.batchId !== batchId ||
      typeof value.receivedAt !== "string" ||
      value.receivedAt.length > 40 ||
      !/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/.test(value.receivedAt) ||
      !Number.isFinite(Date.parse(value.receivedAt))
    )
      throw new Error("Invalid receipt.");
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => undefined);
  }
}

async function httpSample(service, url, interruption) {
  const startedAt = performance.now();
  const signal = AbortSignal.any([interruption, AbortSignal.timeout(deadlineMs)]);
  let response;
  try {
    response = await fetch(new URL("/api/health", url), {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal,
      headers: { Accept: "application/json", "User-Agent": "Stratum-HTTP-Liveness/1" },
    });
    if (response.status !== 200)
      return sample(service, "http_liveness", "problem", "http_unavailable", startedAt);
    try {
      await boundedJson(response, signal);
    } catch (error) {
      return sample(
        service,
        "http_liveness",
        "problem",
        signal.aborted ? errorCategory(error, interruption) : "receipt_invalid",
        startedAt,
      );
    }
    if (signal.aborted) throw signal.reason;
    return sample(service, "http_liveness", "passed", "route_responded", startedAt);
  } catch (error) {
    return sample(
      service,
      "http_liveness",
      "problem",
      errorCategory(error, interruption),
      startedAt,
    );
  } finally {
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => undefined);
  }
}

function certificateSample(service, url, interruption) {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    let socket,
      timer,
      settled = false;
    const finish = (state, category, extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      interruption.removeEventListener("abort", abort);
      socket?.destroy();
      resolve(sample(service, "tls_certificate", state, category, startedAt, extra));
    };
    const abort = () => finish("problem", "interrupted");
    if (interruption.aborted) {
      abort();
      return;
    }
    interruption.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => finish("problem", "timeout"), deadlineMs);
    try {
      socket = connect({
        host: url.hostname,
        port: 443,
        servername: url.hostname,
        rejectUnauthorized: true,
      });
      socket.once("error", (error) => finish("problem", errorCategory(error, interruption)));
      socket.once("secureConnect", () => {
        if (!socket.authorized) {
          finish("problem", "certificate_untrusted");
          return;
        }
        const certificate = socket.getPeerCertificate();
        const validFrom = Date.parse(certificate.valid_from),
          expiresAt = Date.parse(certificate.valid_to),
          now = Date.now();
        if (!Number.isFinite(validFrom) || !Number.isFinite(expiresAt)) {
          finish("problem", "certificate_evidence_unavailable");
          return;
        }
        if (validFrom > now) {
          finish("problem", "certificate_not_yet_valid");
          return;
        }
        if (expiresAt <= now) {
          finish("problem", "certificate_expired");
          return;
        }
        const warning = expiresAt - now <= certificateWarningMs;
        finish(
          warning ? "warning" : "passed",
          warning ? "certificate_expiring" : "certificate_valid",
          { certificateExpiresAt: new Date(expiresAt).toISOString(), warningDays: 14 },
        );
      });
      socket.once("close", () => finish("problem", "transport_error"));
    } catch (error) {
      finish("problem", errorCategory(error, interruption));
    }
  });
}

async function recordSamples(url, batch, interruption, key) {
  const signal = AbortSignal.any([interruption, AbortSignal.timeout(deadlineMs)]);
  const body = JSON.stringify(batch),
    timestamp = String(Date.now());
  const signature = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(`${timestamp}\nPOST\n/v1/health-probe\n`)
    .update(body)
    .digest("hex");
  let response;
  try {
    if (signal.aborted || Buffer.byteLength(body, "utf8") > 8192) throw new Error("Unavailable.");
    response = await fetch(new URL("/v1/health-probe", url), {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-stratum-health-timestamp": timestamp,
        "x-stratum-health-signature": signature,
      },
      body,
    });
    if (response.status !== 200) throw new Error("Unavailable.");
    return await boundedJson(response, signal, "recorded", batch.batchId);
  } catch {
    return { state: "unknown", batchId: batch.batchId, category: "recording_unconfirmed" };
  } finally {
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => undefined);
  }
}

async function main() {
  const recordingRequested = process.argv.length === 4 && process.argv[3] === "--record";
  if (process.argv[2] !== "--probe" || (process.argv.length !== 3 && !recordingRequested)) {
    console.log(
      "Usage: node scripts/probe-health.mjs --probe [--record]. Samples reviewed public/admin HTTP liveness and TLS only.",
    );
    process.exitCode = 2;
    return;
  }
  let targets, recordingKey;
  try {
    if (reviews.HEALTH_MONITOR_TARGETS_REVIEWED !== true) throw new Error("Unavailable.");
    targets = [
      ["public", origin(process.env.PUBLIC_SITE_URL)],
      ["admin", origin(process.env.APP_ORIGIN)],
    ];
    if (targets[0][1].origin === targets[1][1].origin) throw new Error("Unavailable.");
    if (recordingRequested) {
      if (
        [
          "HEALTH_INGEST_SIGNATURE_REVIEWED",
          "HEALTH_INGEST_TARGETS_REVIEWED",
          "HEALTH_PROBE_RECORDING_REVIEWED",
        ].some((name) => reviews[name] !== true) ||
        Object.keys(process.env).some((name) =>
          /DATABASE_URL|SERVICE_ROLE|SUPABASE_SECRET|PAYSTACK|BREVO|SMTP|INVITATION_ENVELOPE|DEPLOY_TOKEN|MQTT_PUBLISH/i.test(
            name,
          ),
        )
      )
        throw new Error("Unavailable.");
      recordingKey = process.env.HEALTH_INGEST_HMAC_KEY;
      if (
        typeof recordingKey !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(recordingKey) ||
        Buffer.from(recordingKey, "base64url").length !== 32 ||
        Buffer.from(recordingKey, "base64url").toString("base64url") !== recordingKey
      )
        throw new Error("Unavailable.");
    }
  } catch {
    console.log(JSON.stringify({ state: "unavailable", category: "configuration_unavailable" }));
    process.exitCode = 2;
    return;
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const samples = await Promise.all(
      targets.flatMap(([service, url]) => [
        httpSample(service, url, controller.signal),
        certificateSample(service, url, controller.signal),
      ]),
    );
    const batch = { batchId: randomUUID(), samples };
    const recording = recordingRequested
      ? await recordSamples(targets[1][1], batch, controller.signal, recordingKey)
      : { state: "not_requested" };
    const problem =
      samples.some((value) => value.state !== "passed") || recording.state === "unknown";
    console.log(
      JSON.stringify({
        state: problem ? "attention_required" : "sampled",
        recordedAt: new Date().toISOString(),
        samples,
        unavailable: [
          "protected_workflows",
          "isolated_backend",
          "payments",
          "mqtt",
          "notification_delivery",
          "backup_restore_age",
          "abuse_control",
        ],
        coverage: "two_http_routes_and_separately_sampled_tls_certificates",
        batchId: batch.batchId,
        recording,
      }),
    );
    process.exitCode = problem ? 1 : 0;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

await main();
