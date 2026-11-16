/**
 * Checks built Next.js server traces and artifact filenames for test-only material.
 * Run with no arguments to check both applications, or pass stratum / stratum-stem.
 * Reads generated file lists only; never opens environment files or credentials.
 * Prints finite application/count summaries and exits nonzero for missing builds,
 * malformed traces, symbolic links or included test paths. This does not verify live integrations.
 */
import assert from "node:assert/strict";
import { lstat, readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const requested = process.argv.slice(2);
const applications = requested.length ? requested : ["stratum", "stratum-stem"];
assert(
  applications.length <= 2 &&
    new Set(applications).size === applications.length,
);
assert(
  applications.every((name) => name === "stratum" || name === "stratum-stem"),
);
const testPath =
  /(?:^|\/)(?:tests|__tests__|test-results|playwright-report|coverage)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:vitest|playwright)\.config\.[cm]?[jt]s$|(?:^|\/)scripts\/sql-[^/]+\.mjs$/;
const normalized = (file) => file.replaceAll("\\", "/");
async function artifactsIn(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = resolve(directory, entry.name);
    assert(
      !entry.isSymbolicLink(),
      "Artifact inspection refuses symbolic links",
    );
    assert(
      !testPath.test(normalized(file)),
      "Test-only artifact found in production output",
    );
    if (entry.isDirectory()) files.push(...(await artifactsIn(file)));
    else files.push(file);
  }
  return files;
}
const summaries = [];
for (const application of applications) {
  const next = resolve(root, application, ".next");
  assert(
    (await lstat(resolve(next, "BUILD_ID"))).isFile(),
    "Production build required",
  );
  const artifacts = [
    ...(await artifactsIn(resolve(next, "server"))),
    ...(await artifactsIn(resolve(next, "static"))),
  ];
  const traces = artifacts.filter((file) => file.endsWith(".nft.json"));
  traces.push(resolve(next, "next-server.js.nft.json"));
  let referencedFiles = 0;
  for (const trace of traces) {
    const stat = await lstat(trace);
    assert(
      stat.isFile() && !stat.isSymbolicLink() && stat.size <= 4 * 1024 * 1024,
    );
    const value = JSON.parse(await readFile(trace, "utf8"));
    assert(
      Array.isArray(value.files) &&
        value.files.every((file) => typeof file === "string"),
    );
    assert(
      value.files.every((file) => !testPath.test(normalized(file))),
      "Test-only file is referenced by a production server trace",
    );
    referencedFiles += value.files.length;
  }
  summaries.push({
    application,
    artifactFiles: artifacts.length,
    serverTraces: traces.length,
    referencedFiles,
    testFilesIncluded: 0,
  });
}
console.log(JSON.stringify({ status: "passed", applications: summaries }));
