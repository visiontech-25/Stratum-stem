import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { test } from "node:test";
import { checkLiveAuthConnections, evaluateAuthConfiguration, staffAuthorityDiagnostics, staffFunctionPrivilegeDiagnostics } from "../docs/tools/auth-live-checks.mjs";

const root = new URL("../stratum-stem/", import.meta.url);
const require = createRequire(new URL("package.json", root));
const ts = require("typescript");
const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString("base64")}`;
const foundation = moduleUrl(await readFile(new URL("src/lib/configuration.ts", root), "utf8"));
const runtime = await import(moduleUrl((await readFile(new URL("src/lib/account-runtime-configuration.ts", root), "utf8")).replace('"./configuration"', JSON.stringify(foundation))));
const configuration = {
  state: "enabled", supabaseUrl: "https://synthetic.supabase.co", publishableKey: "sb_publishable_synthetic-public-00000",
  rateLimitUrl: "https://synthetic.upstash.io", rateLimitToken: "synthetic-private-token-00000",
};

test("pending reviews do not hide malformed inputs and are never changed by validation", () => {
  const environment = {
    NEXT_PUBLIC_APP_ORIGIN: "http://127.0.0.1:3000",
    NEXT_PUBLIC_SUPABASE_URL: configuration.supabaseUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: configuration.publishableKey,
    ACCOUNT_CSRF_SECRET: "s".repeat(43), ACCOUNT_RATE_LIMIT_REST_URL: "not-an-endpoint",
    ...Object.fromEntries(runtime.ACCOUNT_REVIEW_GATES.map(name => [name, "false"])),
  };
  const before = { ...environment };
  assert.equal(runtime.readAccountRuntimeConfiguration(environment).state, "disabled");
  assert.throws(() => evaluateAuthConfiguration(runtime.readAccountRuntimeConfiguration, environment, runtime.ACCOUNT_REVIEW_GATES), /ACCOUNT_RATE_LIMIT_REST_URL/);
  assert.deepEqual(environment, before);
});

test("provider probes use bounded verified requests and Redis EVAL without writing keys", async () => {
  const calls = [];
  const result = await checkLiveAuthConnections(configuration, {
    fetch: async (url, options) => {
      calls.push({ url, options });
      return Response.json(url.includes("jwks.json") ? { keys: [{}] } : { result: 1 });
    },
  });
  assert.equal(result.supabase.state, "passed");
  assert.equal(result.redis.state, "passed");
  assert.equal(calls.length, 2);
  for (const { options } of calls) {
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.deepEqual(JSON.parse(calls[1].options.body), ["EVAL", "return 1", 0]);
  assert.ok(!JSON.stringify(result).includes(configuration.rateLimitToken));
});

test("provider authentication errors and oversized responses expose fixed reasons only", async () => {
  const result = await checkLiveAuthConnections(configuration, {
    fetch: async url => url.includes("jwks.json")
      ? new Response(configuration.publishableKey, { status: 401 })
      : Response.json({ error: configuration.rateLimitToken }),
  });
  assert.equal(result.supabase.reason, "CHECK_PROJECT_PUBLISHABLE_KEY");
  assert.equal(result.redis.reason, "CHECK_UPSTASH_TOKEN_AND_PERMISSIONS");
  assert.ok(!JSON.stringify(result).includes("synthetic-private"));
  const oversized = await checkLiveAuthConnections(configuration, {
    fetch: async () => new Response("x".repeat(70000)),
  });
  assert.equal(oversized.supabase.state, "failed");
  assert.equal(oversized.redis.state, "failed");
});

test("restricted SQL uses TLS, read-only transaction and runtime ACL checks then closes", async () => {
  const statements = [];
  let ended = false;
  class Client {
    constructor(options) {
      assert.equal(options.ssl.rejectUnauthorized, true);
      assert.equal(typeof options.ssl.checkServerIdentity, "function");
      assert.equal(options.options, "");
      assert.ok(options.query_timeout <= 6000);
    }
    on() {}
    async connect() {}
    async query(sql) { statements.push(sql); return { rows: [{ allowed: true }] }; }
    async end() { ended = true; }
  }
  const result = await checkLiveAuthConnections({ ...configuration,
    databaseUrl: "postgresql://synthetic:synthetic@database.example.invalid/postgres",
    databaseHostname: "database.example.invalid", databaseCa: "synthetic-public-ca",
  }, { Client, authorityCheck: "SELECT runtime_authority_check", fetch: async url => Response.json(url.includes("jwks.json") ? { keys: [] } : { result: 1 }) });
  assert.deepEqual(statements, ["BEGIN READ ONLY", "SET LOCAL ROLE stratum_admin", "SELECT runtime_authority_check", "ROLLBACK"]);
  assert.equal(result.database.state, "passed");
  assert.equal(ended, true);
});

test("SQL authentication failures close connections and never disclose the driver message", async () => {
  let ended = false;
  class Client {
    on() {}
    async connect() { throw Object.assign(new Error("synthetic-private-driver-message"), { code: "28P01" }); }
    async end() { ended = true; }
  }
  const result = await checkLiveAuthConnections({ ...configuration,
    databaseUrl: "postgresql://synthetic:synthetic@database.example.invalid/postgres",
    databaseHostname: "database.example.invalid", databaseCa: "synthetic-public-ca",
  }, { Client, authorityCheck: "SELECT runtime_authority_check", fetch: async () => Response.json({ result: 1, keys: [] }) });
  assert.equal(result.database.reason, "CHECK_STAFF_DATABASE_CREDENTIALS");
  assert.equal(ended, true);
  assert.ok(!JSON.stringify(result).includes("synthetic-private"));
});

test("authority diagnostics preserve every actual predicate without splitting nested checks or SQL strings", async () => {
  const source = await readFile(new URL("../stratum/src/lib/staff-session-database.ts", import.meta.url), "utf8");
  const sql = /const authorityCheck = `([\s\S]+?)`/.exec(source)[1];
  const diagnostics = staffAuthorityDiagnostics(sql);
  assert.equal((diagnostics.match(/ AS [a-z_]+/g) ?? []).length, 12);
  assert.ok(diagnostics.includes("AS exact_function_count"));
  assert.ok(diagnostics.includes("p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']"));
  assert.throws(() => staffAuthorityDiagnostics("SELECT true AS allowed"), /structure changed/);
  assert.throws(() => staffAuthorityDiagnostics(`${sql};`), /structure changed/);
  const functions = staffFunctionPrivilegeDiagnostics(sql);
  assert.ok(functions.startsWith("SELECT DISTINCT n.nspname"));
  assert.ok(functions.endsWith("LIMIT 20"));
  assert.ok(functions.includes("p.oid NOT IN ("));
  assert.equal(/SELECT .*auth\.users/s.test(functions), false);
});

test("failed authority reports Boolean catalog predicates and rolls back without exposing rows", async () => {
  const statements = [];
  class Client {
    on() {}
    async connect() {}
    async query(sql) {
      statements.push(sql);
      return { rows: [sql === "SELECT predicates" ? { login_memberships: false, schema_ownership: true } : { allowed: false }] };
    }
    async end() {}
  }
  const result = await checkLiveAuthConnections({...configuration, databaseUrl: "postgresql://synthetic:synthetic@database.example.invalid/postgres", databaseHostname: "database.example.invalid", databaseCa: "synthetic-ca"}, {
    Client, authorityCheck: "SELECT authority", authorityDiagnostics: "SELECT predicates",
    fetch: async () => Response.json({keys: [], result: 1}),
  });
  assert.deepEqual(result.database.failedChecks, ["login_memberships"]);
  assert.deepEqual(statements, ["BEGIN READ ONLY", "SET LOCAL ROLE stratum_admin", "SELECT authority", "SELECT predicates", "ROLLBACK"]);
});
