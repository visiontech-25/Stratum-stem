/** Run one local browser acceptance site against real Auth and rate-limit providers.
 * Usage: node tools/local-auth.mjs admin|public. Signups send real confirmation mail.
 * The isolated build is not deployable release evidence. No source review, environment
 * file or normal Next build is changed. Stop the process to close the listener.
 */
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), "..");
const site = process.argv[2];
if (!["public", "admin"].includes(site) || process.env.NETLIFY || process.env.CI)
  throw new Error("Run locally with admin or public.");
const admin = site === "admin";
const app = join(root, admin ? "stratum" : "stratum-stem");
const require = createRequire(join(app, "package.json"));
const hostname = "127.0.0.1";
const port = admin ? 3001 : 3000;
const host = `${hostname}:${port}`;
const origin = `http://${host}`;
const originField = admin ? "APP_ORIGIN" : "NEXT_PUBLIC_APP_ORIGIN";
const fields = admin
  ? ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_DATABASE_URL",
     "SUPABASE_DATABASE_CA_PEM", "STAFF_DATABASE_USER", "STAFF_DATABASE_PASSWORD",
     "STAFF_CSRF_SECRET", "STAFF_TURNSTILE_SITE_KEY", "STAFF_RATE_LIMIT_REST_URL",
     "STAFF_RATE_LIMIT_REST_TOKEN"]
  : ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "ACCOUNT_CSRF_SECRET",
     "NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY", "ACCOUNT_TURNSTILE_SECRET", "ACCOUNT_ABUSE_NAMESPACE",
     "ACCOUNT_RATE_LIMIT_REST_URL", "ACCOUNT_RATE_LIMIT_REST_TOKEN", "ACCOUNT_TRUSTED_NETWORK_HEADER"];

// Explicit acceptance fixture, like tests/captcha/start-server.mjs. Never apply to the release tree.
const underTest = admin
  ? ["STAFF_AUTH_SCHEMA", "STAFF_AUTH_ISSUANCE", "STAFF_SIGNED_MFA_PROVENANCE",
     "STAFF_AUTH_DISPATCH", "STAFF_OAUTH_COMPLETION", "STAFF_TLS_ISOLATION",
     "STAFF_ABUSE_CONTROLS", "STAFF_AUTH_REVOCATION", "STAFF_PAGE_ADMISSION"]
  : ["ACCOUNT_AUTH_CONFIGURATION", "ACCOUNT_SIGNED_IDENTITY", "ACCOUNT_PKCE_REDIRECTS",
     "ACCOUNT_TURNSTILE", "ACCOUNT_ABUSE_CONTROLS", "ACCOUNT_NETWORK_INGRESS",
     "ACCOUNT_AUTH_REVOCATION", "ACCOUNT_SESSION_FENCES", "ACCOUNT_INITIATION_PRESENTATION"];

async function serve() {
  if (process.env[originField] !== origin || (!admin && process.env.ACCOUNT_TRUSTED_NETWORK_HEADER !== "x-real-ip"))
    throw new Error("Use the exact loopback origin and local network header.");
  const next = require("next");
  const serverApp = next({ dev: false, dir: process.cwd(), hostname, port });
  const handle = serverApp.getRequestHandler();
  await serverApp.prepare();
  const server = createServer((req, res) => {
    // Browser cookies are host-wide, not port-wide. Keep each site's cookies on its own side.
    if (req.socket.remoteAddress !== hostname || req.headers.host !== host || !/^\/(?![\\/])/.test(req.url)) {
      res.writeHead(403).end();
      return;
    }
    for (const key of Object.keys(req.headers)) {
      if (key.startsWith("x-forwarded-") || ["forwarded", "cf-connecting-ip", "x-real-ip"].includes(key))
        delete req.headers[key];
    }
    req.headers["x-real-ip"] = req.socket.remoteAddress;
    if (req.headers.cookie) {
      req.headers.cookie = req.headers.cookie.split(";").map((v) => v.trim()).filter((v) =>
        admin ? /^stratum-(?!account-)/.test(v) : v.startsWith("stratum-account-")
      ).join("; ");
    }
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.listen(port, hostname, () => console.log(`${site} local acceptance: ${origin}/login`));
}

async function launch() {
  const local = createRequire(require.resolve("next/package.json"))("@next/env");
  const { combinedEnv } = local.loadEnvConfig(app, false, { info() {}, error() { throw new Error("Cannot load site settings."); } }, true);
  if (combinedEnv[originField] !== origin || (!admin && combinedEnv.ACCOUNT_TRUSTED_NETWORK_HEADER !== "x-real-ip"))
    throw new Error("Local origin or network configuration does not match this site.");
  const base = { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" };
  for (const name of ["PATH", "SystemRoot", "USERPROFILE", "HOME", "LOCALAPPDATA", "APPDATA", "TMP", "TEMP", "ComSpec", "PATHEXT"])
    if (process.env[name]) base[name] = process.env[name];
  const runtime = { ...base, [originField]: origin };
  for (const field of fields) {
    if (!combinedEnv[field]) throw new Error(`Missing ${field}`);
    runtime[field] = combinedEnv[field];
  }
  if (admin) runtime.ADMIN_RUNTIME_MODEL = "isolated";
  const scratch = join(root, ".work");
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, `local-auth-${site}-`));
  async function run(args, env) {
    const child = spawn(process.execPath, args, { cwd: dir, env, stdio: "inherit", windowsHide: true });
    const stop = () => child.kill();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      await new Promise((done, fail) => {
        child.once("error", fail);
        child.once("exit", (code, signal) => code === 0 || signal ? done() : fail(new Error(`Local ${site} process failed.`)));
      });
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
  try {
    for (const path of ["src", "contracts", "public", "package.json", "tsconfig.json", "postcss.config.mjs"])
      await cp(join(app, path), join(dir, path), { recursive: true, filter: (f) => !/\.test\.[^/\\]+$/.test(f) });
    await symlink(join(app, "node_modules"), join(dir, "node_modules"), "junction");
    const config = await readFile(join(app, "next.config.ts"), "utf8");
    await writeFile(join(dir, "next.config.ts"), config.replace("export default config;",
      `config.turbopack = { root: ${JSON.stringify(root)} };\nexport default config;`));
    const reviewFile = join(dir, "src/lib/runtime-reviews.json");
    const known = JSON.parse(await readFile(reviewFile, "utf8"));
    const fixture = Object.fromEntries(Object.keys(known).map((name) => [name, false]));
    for (const name of underTest) {
      const field = `${name}_REVIEWED`;
      if (!Object.hasOwn(fixture, field)) throw new Error(`Unknown acceptance field: ${field}`);
      fixture[field] = true;
    }
    await writeFile(reviewFile, JSON.stringify(fixture));
    // Next inlines public values at build time. No server credentials are needed until startup.
    const build = { ...base };
    for (const [key, value] of Object.entries(runtime)) if (key.startsWith("NEXT_PUBLIC_")) build[key] = value;
    await run([join(app, "node_modules/next/dist/bin/next"), "build", dir], build);
    await run([script, site, "--serve"], runtime);
  } finally {
    // Unlink the owned junction first; never traverse the application's dependencies during cleanup.
    await rm(join(dir, "node_modules"), { force: true });
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[3] === "--serve") await serve();
else if (process.argv.length === 3) await launch();
else throw new Error("Expected admin or public.");
