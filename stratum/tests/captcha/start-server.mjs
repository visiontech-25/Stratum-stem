/** Build and serve an isolated CAPTCHA preview of the actual admin source.
 * Synthetic settings come from playwright.captcha.config.ts. Only the copied
 * review file is changed; local credentials and the application's build are never
 * copied or modified. Preview artifacts stay in the repository's ignored .work.
 * Build/start failures exit nonzero; Playwright owns and stops the process tree.
 */
import { cp, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const application = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workspace = dirname(application);
const temporaryRoot = join(workspace, ".work");
await mkdir(temporaryRoot, { recursive: true });
const preview = await mkdtemp(join(temporaryRoot, "captcha-preview-"));
// Copy an explicit inventory only: environment files and existing builds cannot enter the preview.
for (const path of [
  "src",
  "public",
  "contracts",
  "package.json",
  "tsconfig.json",
  "postcss.config.mjs",
])
  await cp(join(application, path), join(preview, path), {
    recursive: true,
    filter: (source) => !/\.test\.[^/\\]+$/.test(source),
  });
await symlink(join(application, "node_modules"), join(preview, "node_modules"), "junction");
const config = await readFile(join(application, "next.config.ts"), "utf8");
await writeFile(
  join(preview, "next.config.ts"),
  config.replace(
    "export default config;",
    `config.turbopack = { root: ${JSON.stringify(workspace)} };\nexport default config;`,
  ),
);
const reviewsPath = join(preview, "src/lib/runtime-reviews.json");
const original = JSON.parse(await readFile(reviewsPath, "utf8"));
const reviews = Object.fromEntries(Object.keys(original).map((name) => [name, false]));
for (const name of [
  "STAFF_AUTH_SCHEMA_REVIEWED",
  "STAFF_AUTH_ISSUANCE_REVIEWED",
  "STAFF_SIGNED_MFA_PROVENANCE_REVIEWED",
  "STAFF_AUTH_DISPATCH_REVIEWED",
  "STAFF_OAUTH_COMPLETION_REVIEWED",
  "STAFF_TLS_ISOLATION_REVIEWED",
  "STAFF_ABUSE_CONTROLS_REVIEWED",
  "STAFF_AUTH_REVOCATION_REVIEWED",
]) {
  if (typeof original[name] !== "boolean") throw new Error(`Missing preview review: ${name}`);
  reviews[name] = true;
}
await writeFile(reviewsPath, JSON.stringify(reviews));
const next = join(application, "node_modules/next/dist/bin/next");
async function run(args) {
  const child = spawn(process.execPath, [next, ...args], {
    cwd: preview,
    stdio: "inherit",
    windowsHide: true,
  });
  const stop = () => child.kill();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await new Promise((resolveRun, reject) => {
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? resolveRun() : reject(new Error("CAPTCHA preview process failed.")),
      );
    });
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}
await run(["build", preview]);
await run(["start", preview, "--hostname", "127.0.0.1", "--port", "43003"]);
