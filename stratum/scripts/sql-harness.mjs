import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isOwnerCaseLabel, parseOwnerCases, runOwnerCampaign } from "./sql-owner-campaign.mjs";
import { isStaffCaseLabel, parseStaffCases, runStaffCampaign } from "./sql-staff-campaign.mjs";
import { isNativeCaseLabel, parseNativeCases, runNativeCampaign } from "./sql-native-campaign.mjs";

const operator = "stratum_test_operator";
const scriptPath = fileURLToPath(import.meta.url);
const reportPath = path.resolve(path.dirname(scriptPath), "../test-results/sql-harness.json");
const postgresEnvironmentKey = /^(?:PG|NODE_PG_FORCE_NATIVE$)/i;

export class PostgreSQLUnavailable extends Error {}

export function parseArguments(args) {
  const result = { sql: [], cases: undefined, pgBin: undefined, campaign: "owner" };
  let selectedCampaign = false;
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (
      !["--sql", "--cases", "--pg-bin", "--campaign"].includes(flag) ||
      !value ||
      value.startsWith("--")
    )
      throw new Error(
        "Use --sql, --cases, optional --pg-bin and optional --campaign owner|staff|native.",
      );
    if (flag === "--campaign") {
      if (selectedCampaign || !["owner", "staff", "native"].includes(value))
        throw new Error("Select one fixed owner, staff or native campaign.");
      selectedCampaign = true;
      result.campaign = value;
      continue;
    }
    if (!path.isAbsolute(value) || value.includes("\0"))
      throw new Error("Harness inputs must be absolute local paths, never connection settings.");
    if (flag === "--sql") result.sql.push(path.normalize(value));
    else {
      const key = flag === "--cases" ? "cases" : "pgBin";
      if (result[key]) throw new Error("Duplicate harness option.");
      result[key] = path.normalize(value);
    }
  }
  if (!result.cases || result.sql.length < 1 || result.sql.length > 192)
    throw new Error("Supply ordered --sql inputs and one --cases SQL file.");
  if (new Set([...result.sql, result.cases].map(canonicalPath)).size !== result.sql.length + 1)
    throw new Error("SQL input paths must be distinct.");
  return result;
}

export function selectCampaign(name) {
  if (name === "owner") return { parse: parseOwnerCases, run: runOwnerCampaign };
  if (name === "staff") return { parse: parseStaffCases, run: runStaffCampaign };
  if (name === "native") return { parse: parseNativeCases, run: runNativeCampaign };
  throw new Error("Select one fixed owner, staff or native campaign.");
}

function canonicalPath(value) {
  const normalized = path.normalize(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function assertPostgresEnvironment(source) {
  // Inspect names only. Reject even empty settings before importing pg: its
  // constructor falls back for false/empty values and its entrypoint selects
  // the native driver at import time. Never change the caller's environment.
  if (Object.keys(source).some((key) => postgresEnvironmentKey.test(key)))
    throw new Error("Ambient PostgreSQL settings are not accepted by this harness.");
}

export function isolatedChildEnvironment(source) {
  const environment = Object.fromEntries(
    Object.keys(source)
      .filter((key) => !postgresEnvironmentKey.test(key))
      .map((key) => [key, source[key]]),
  );
  return { ...environment, LC_ALL: "C", LANG: "C" };
}

export async function preservingFailure(action, cleanup) {
  let failed = false;
  let failure;
  let result;
  try {
    result = await action();
  } catch (error) {
    failed = true;
    failure = error;
  }
  try {
    await cleanup();
  } catch {
    const error = new Error("Owned-resource cleanup did not finish.", {
      cause: failed ? failure : undefined,
    });
    error.cleanupFailed = true;
    throw error;
  }
  if (failed) throw failure;
  return result;
}

export function describeFailure(error) {
  let primary = error;
  let cleanupFailed = false;
  const seen = new Set();
  while (primary?.cleanupFailed) {
    cleanupFailed = true;
    if (primary.cause === undefined || seen.has(primary)) break;
    seen.add(primary);
    primary = primary.cause;
  }
  const result = {
    status: !cleanupFailed && primary instanceof PostgreSQLUnavailable ? "not-run" : "failed",
    failure: /^[A-Z0-9]{5}$/.test(primary?.code ?? "")
      ? `SQLSTATE ${primary.code}`
      : "Harness/precondition/campaign failure",
  };
  if (
    isOwnerCaseLabel(primary?.caseLabel) ||
    isStaffCaseLabel(primary?.caseLabel) ||
    isNativeCaseLabel(primary?.caseLabel)
  )
    result.caseLabel = primary.caseLabel;
  return result;
}

export async function endClient(client, milliseconds = 3_000) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => client.end()),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Owned PostgreSQL client did not close.")),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readSql(file) {
  const status = await fs.lstat(file);
  if (
    !status.isFile() ||
    status.isSymbolicLink() ||
    status.size > 1_048_576 ||
    path.extname(file).toLowerCase() !== ".sql" ||
    canonicalPath(await fs.realpath(file)) !== canonicalPath(file)
  )
    throw new Error("SQL inputs must be bounded regular local SQL files without symbolic links.");
  const text = await fs.readFile(file, "utf8");
  if (!text.trim() || text.includes("\0"))
    throw new Error("SQL input is empty or contains a null byte.");
  return {
    text,
    name: path.basename(file),
    sha256: createHash("sha256").update(text).digest("hex"),
  };
}

/** Runs a local PostgreSQL utility with a bounded lifetime and sanitized failures.
 * @param {string} binary Local executable path or installed utility name.
 * @param {string[]} args Utility arguments; never logged by this helper.
 * @param {{signal?: AbortSignal, timeout?: number, captureOutput?: boolean}} options
 * Cancellation, positive timeout in milliseconds, and whether to capture up to 64 KiB.
 * @returns {Promise<string>} Captured output (empty when disabled); rejects on failure or cancellation.
 */
export function execute(binary, args, { signal, timeout = 45_000, captureOutput = true } = {}) {
  return new Promise((resolve, reject) => {
    let output = "";
    let timedOut = false;
    const child = spawn(binary, args, {
      shell: false,
      windowsHide: true,
      env: isolatedChildEnvironment(process.env),
      stdio: captureOutput ? ["ignore", "pipe", "pipe"] : "ignore",
      signal,
    });
    const collect = (chunk) => {
      output = (output + chunk.toString()).slice(0, 65_536);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.once("error", (error) => {
      clearTimeout(timer);
      if (error.code === "ENOENT")
        reject(new PostgreSQLUnavailable("PostgreSQL binaries are unavailable."));
      else reject(new Error("Local PostgreSQL process could not start."));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && !timedOut && !signal?.aborted) resolve(output);
      else reject(new Error("Local PostgreSQL process failed; no SQL success is claimed."));
    });
  });
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function validateBinaries(pgBin, signal) {
  const binaries = Object.fromEntries(
    ["initdb", "pg_ctl", "pg_controldata"].map((name) => [
      name,
      pgBin ? path.join(pgBin, `${name}${process.platform === "win32" ? ".exe" : ""}`) : name,
    ]),
  );
  const versions = [];
  for (const binary of Object.values(binaries)) {
    const version = await execute(binary, ["--version"], { signal });
    const major = Number(/\(PostgreSQL\)\s+(\d+)/.exec(version)?.[1]);
    if (!Number.isInteger(major) || major < 16)
      throw new PostgreSQLUnavailable("PostgreSQL 16 or newer is required; checks were not run.");
    versions.push(major);
  }
  if (new Set(versions).size !== 1)
    throw new PostgreSQLUnavailable("PostgreSQL binary versions differ.");
  return { ...binaries, major: versions[0] };
}

async function createOwnedCluster(binaries, Client, signal, track) {
  const token = randomBytes(32).toString("hex");
  const password = randomBytes(32).toString("base64url");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stratum-sql-"));
  const data = path.join(root, "data");
  const marker = path.join(root, ".stratum-harness-owner");
  const passwordFile = path.join(root, "operator.password");
  const cluster = { root, data, token, marker, binaries, Client, signal, clients: new Set() };
  // Track immediately: even chmod, marker creation and initdb failures reach
  // the outer cleanup. An unmarked root may only be removed while still empty.
  track(cluster);
  cluster.rootIdentity = await fs.lstat(root);
  await fs.chmod(root, 0o700);
  await fs.writeFile(marker, token, { flag: "wx", mode: 0o600 });
  cluster.markerReady = true;
  await fs.writeFile(passwordFile, `${password}\n`, { flag: "wx", mode: 0o600 });
  await execute(
    binaries.initdb,
    [
      "-D",
      data,
      "--username",
      operator,
      "--pwfile",
      passwordFile,
      "--encoding=UTF8",
      "--locale=C",
      "--auth-host=scram-sha-256",
      "--auth-local=reject",
    ],
    { signal },
  );
  await fs.unlink(passwordFile);
  const control = await execute(binaries.pg_controldata, [data], { signal });
  cluster.systemId = /Database system identifier:\s*(\d+)/.exec(control)?.[1];
  if (!cluster.systemId) throw new Error("Fresh cluster identity could not be established.");
  cluster.port = await unusedPort();
  await fs.appendFile(
    path.join(data, "postgresql.conf"),
    `\n# Disposable synthetic harness only; not production TLS configuration.\nlisten_addresses = '127.0.0.1'\nport = ${cluster.port}\nunix_socket_directories = ''\nssl = off\nmax_connections = 12\nshared_buffers = '16MB'\nlog_statement = 'none'\nlog_connections = off\nlog_disconnections = off\nstatement_timeout = '15s'\nlock_timeout = '10s'\n`,
  );
  // A port collision aborts startup. Never connect to an existing target instead.
  // Windows postgres descendants can retain pg_ctl's output handles after it exits.
  // The server already writes to -l; inherited pipes must not hold startup open.
  cluster.startAttempted = true;
  await execute(
    binaries.pg_ctl,
    ["-D", data, "-l", path.join(root, "postgres.log"), "-w", "-t", "30", "start"],
    { signal, captureOutput: false },
  );
  cluster.credentials = Object.freeze({
    host: "127.0.0.1",
    port: cluster.port,
    user: operator,
    password,
    ssl: false,
    sslnegotiation: "postgres",
    client_encoding: "UTF8",
    pipeline: false,
    connectionTimeoutMillis: 5_000,
    query_timeout: 20_000,
    application_name: "stratum-synthetic-harness",
  });
  await assertOwnedFiles(cluster);
  return cluster;
}

async function assertOwnedRoot(cluster) {
  const current = await fs.lstat(cluster.root);
  if (
    !path.basename(cluster.root).startsWith("stratum-sql-") ||
    canonicalPath(path.dirname(cluster.root)) !== canonicalPath(os.tmpdir()) ||
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    !cluster.rootIdentity ||
    current.dev !== cluster.rootIdentity.dev ||
    current.ino !== cluster.rootIdentity.ino ||
    canonicalPath(await fs.realpath(cluster.root)) !== canonicalPath(cluster.root)
  )
    throw new Error("Harness resource ownership changed; cleanup refused.");
}

async function assertOwnedFiles(cluster) {
  await assertOwnedRoot(cluster);
  if (
    !cluster.markerReady ||
    !(await fs.lstat(cluster.marker)).isFile() ||
    (await fs.readFile(cluster.marker, "utf8")) !== cluster.token
  )
    throw new Error("Harness resource ownership changed; cleanup refused.");
  let data;
  try {
    data = await fs.lstat(cluster.data);
  } catch (error) {
    if (error.code !== "ENOENT" || cluster.systemId) throw error;
  }
  if (
    data &&
    (!data.isDirectory() ||
      data.isSymbolicLink() ||
      canonicalPath(await fs.realpath(cluster.data)) !== canonicalPath(cluster.data))
  )
    throw new Error("Harness data directory changed; cleanup refused.");
  if (cluster.systemId) {
    const control = await execute(cluster.binaries.pg_controldata, [cluster.data]);
    if (/Database system identifier:\s*(\d+)/.exec(control)?.[1] !== cluster.systemId)
      throw new Error("Harness cluster identity changed; cleanup refused.");
  }
}

function assertActive(cluster) {
  cluster.signal.throwIfAborted();
  if (cluster.connectionFailed) throw new Error("An owned PostgreSQL connection failed.");
}

async function connect(cluster, database) {
  assertActive(cluster);
  assertPostgresEnvironment(process.env);
  await assertOwnedFiles(cluster);
  assertActive(cluster);
  const client = new cluster.Client({ ...cluster.credentials, database });
  cluster.clients.add(client);
  client.on("error", () => {
    cluster.connectionFailed = true;
  });
  const cancel = () => {
    void endClient(client).catch(() => {});
  };
  cluster.signal.addEventListener("abort", cancel, { once: true });
  client.once("end", () => cluster.signal.removeEventListener("abort", cancel));
  return preservingFailure(
    async () => {
      await client.connect();
      assertActive(cluster);
      const {
        rows: [identity],
      } = await client.query(`SELECT session_user AS operator,
      pg_catalog.host(inet_server_addr()) AS host, current_setting('port')::integer AS port,
      current_setting('data_directory') AS directory,
      (pg_control_system()).system_identifier::text AS system_id,
      current_database() AS database`);
      if (
        identity.operator !== operator ||
        identity.host !== "127.0.0.1" ||
        identity.port !== cluster.port ||
        identity.system_id !== cluster.systemId ||
        canonicalPath(identity.directory) !== canonicalPath(cluster.data) ||
        identity.database !== database
      )
        throw new Error("Connected database is not the harness-created cluster; SQL refused.");
      assertActive(cluster);
      return client;
    },
    async () => {
      // Successful connections stay tracked until their caller closes them.
      if (!client._connected || cluster.signal.aborted) await closeClient(cluster, client);
    },
  ).catch(async (error) => {
    return preservingFailure(
      () => {
        throw error;
      },
      () => closeClient(cluster, client),
    );
  });
}

async function closeClient(cluster, client) {
  await endClient(client);
  cluster.clients.delete(client);
}

async function withClient(cluster, database, task) {
  const client = await connect(cluster, database);
  return preservingFailure(
    () => task(client),
    () => closeClient(cluster, client),
  );
}

async function closeCaseClients(cluster, clients) {
  const closed = await Promise.allSettled(clients.map((client) => closeClient(cluster, client)));
  if (closed.some((result) => result.status === "rejected"))
    throw new Error("Owned PostgreSQL clients did not all close.");
}

async function disposeCluster(cluster) {
  if (!cluster.markerReady) {
    await assertOwnedRoot(cluster);
    await fs.rmdir(cluster.root); // No recursive removal of an unmarked/nonempty root.
    return;
  }
  await Promise.allSettled([...cluster.clients].map((client) => closeClient(cluster, client)));
  await assertOwnedFiles(cluster);
  if (cluster.startAttempted) {
    let pid;
    try {
      pid = await fs.readFile(path.join(cluster.data, "postmaster.pid"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (pid) {
      const fields = pid.split(/\r?\n/);
      if (
        canonicalPath(fields[1]) !== canonicalPath(cluster.data) ||
        Number(fields[3]) !== cluster.port
      )
        throw new Error("Postmaster ownership differs; stop and cleanup refused.");
      await execute(cluster.binaries.pg_ctl, [
        "-D",
        cluster.data,
        "-m",
        "immediate",
        "-w",
        "-t",
        "30",
        "stop",
      ]);
    }
  }
  await closeCaseClients(cluster, [...cluster.clients]);
  await assertOwnedFiles(cluster);
  await fs.rm(cluster.root, { recursive: true, force: false });
}

async function withCase(cluster, template, label, task) {
  const database = `stratum_case_${randomBytes(12).toString("hex")}`;
  const clients = [];
  let created = false;
  return preservingFailure(
    async () => {
      await withClient(cluster, "postgres", async (control) => {
        await control.query(`CREATE DATABASE ${database} TEMPLATE ${template}`);
        created = true;
      });
      return task(async () => {
        const client = await connect(cluster, database);
        clients.push(client);
        return client;
      }, label);
    },
    async () => {
      // Wait for every close before DROP. pg is explicitly non-pipelined: end()
      // disconnects active queries, releasing both sides of failed lock cases.
      await closeCaseClients(cluster, clients);
      if (!created || cluster.signal.aborted || cluster.connectionFailed) return;
      await withClient(cluster, "postgres", (drop) =>
        drop.query(`DROP DATABASE IF EXISTS ${database}`),
      );
    },
  );
}

export async function runHarness(options, report) {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  let cluster;
  try {
    await preservingFailure(
      async () => {
        assertPostgresEnvironment(process.env);
        // No static pg import: ambient native-driver selection is rejected first.
        const { default: pg } = await import("pg");
        const files = await Promise.all(options.sql.map(readSql));
        const casesFile = await readSql(options.cases);
        const campaign = selectCampaign(options.campaign);
        report.campaign = options.campaign;
        const cases = campaign.parse(casesFile.text);
        report.inputs = [...files, casesFile].map(({ name, sha256 }) => ({ name, sha256 }));
        const binaries = await validateBinaries(options.pgBin, abort.signal);
        report.postgresqlMajor = binaries.major;
        await createOwnedCluster(binaries, pg.Client, abort.signal, (owned) => {
          cluster = owned;
          report.cleanup = "owned resource cleanup pending";
        });
        const template = `stratum_fixture_${randomBytes(12).toString("hex")}`;
        await withClient(cluster, "postgres", async (setup) => {
          const {
            rows: [fresh],
          } = await setup.query(`SELECT NOT EXISTS (
          SELECT 1 FROM pg_namespace WHERE nspname IN ('auth', 'app_private', 'stratum_test_lab')
        ) AS clean`);
          if (!fresh.clean) throw new Error("Unexpected preexisting namespaces; fixtures refused.");
          await setup.query(`CREATE DATABASE ${template}`);
        });
        await withClient(cluster, template, async (fixture) => {
          for (const file of files) {
            assertActive(cluster);
            await fixture.query(file.text);
            report.applied.push(file.name);
          }
        });
        await campaign.run(
          cases,
          (label, task) => {
            assertActive(cluster);
            return withCase(cluster, template, label, task);
          },
          (label) => {
            report.passed.push(label);
            process.stdout.write(`PASS: ${label}\n`);
          },
          { signal: abort.signal },
        );
        assertActive(cluster);
      },
      async () => {
        if (!cluster) return; // Do not claim removal when nothing was created.
        try {
          await disposeCluster(cluster);
          report.cleanup = "owned resources removed";
        } catch {
          report.cleanup = "cleanup failed or ownership changed; resources may remain";
          throw new Error("Owned-resource cleanup failed.");
        }
      },
    );
    report.status = "passed"; // Only after all cases AND owned cleanup succeed.
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}

async function main() {
  const report = {
    status: "failed",
    startedAt: new Date().toISOString(),
    applied: [],
    passed: [],
    cleanup: "no cluster created",
    limitations: ["Synthetic Auth only", "No hosted, MFA provenance, TLS or isolation evidence"],
  };
  try {
    await runHarness(parseArguments(process.argv.slice(2)), report);
  } catch (error) {
    Object.assign(report, describeFailure(error));
    process.stderr.write(
      `${report.status === "not-run" ? "NOT RUN" : "FAILED"}: ${report.failure}.\n`,
    );
    process.exitCode = report.status === "not-run" ? 2 : 1;
  } finally {
    report.finishedAt = new Date().toISOString();
    await fs.mkdir(path.dirname(reportPath), { recursive: true });
    await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  main().catch(() => {
    process.stderr.write("FAILED: SQL harness could not record its result.\n");
    process.exitCode = 1;
  });
}
