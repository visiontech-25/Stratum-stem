import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const RELEASE_SHA256 = "27db24eb9a79372add0bae9ca64be7f5b412290c22ce3a03e6c918e6243bd741";
export const RELEASE_FILES = Object.freeze(["foundation.json", "tokens.css"]);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sameFiles = (names, expected) =>
  JSON.stringify([...names].sort()) === JSON.stringify([...expected].sort());

export function verifyRelease(manifestBytes, files) {
  if (sha256(manifestBytes) !== RELEASE_SHA256) {
    throw new Error(
      "Pinned manifest changed; review a new version instead of rewriting this release.",
    );
  }
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (
    manifest.version !== "0.1.0" ||
    manifest.owner !== "stratum-stem-public" ||
    manifest.scope !== "public-safe-m0"
  ) {
    throw new Error("Release identity is not the approved public-safe M0 contract.");
  }
  if (
    !sameFiles(Object.keys(manifest.files), RELEASE_FILES) ||
    !sameFiles(Object.keys(files), RELEASE_FILES)
  ) {
    throw new Error("Release contains missing or unexpected files.");
  }
  for (const name of RELEASE_FILES) {
    if (sha256(files[name]) !== manifest.files[name]) {
      throw new Error(
        `Contract drift: ${name}. Restore the pinned release or review a new version.`,
      );
    }
  }
  return manifest.version;
}

export async function checkContracts(root) {
  const directory = resolve(root, "contracts/v0.1.0");
  const names = await readdir(directory);
  if (!sameFiles(names, [...RELEASE_FILES, "release.json"])) {
    throw new Error("Contract directory contains missing or unexpected files.");
  }
  for (const name of names) {
    const entry = await lstat(resolve(directory, name));
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error("Contract files must be regular consumer-local files.");
    }
  }
  const files = {};
  for (const name of RELEASE_FILES) files[name] = await readFile(resolve(directory, name));
  return verifyRelease(await readFile(resolve(directory, "release.json")), files);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  try {
    console.log(
      `Public-safe contract v${await checkContracts(root)} matches the consumer's pinned SHA256 release.`,
    );
  } catch {
    console.error(
      "Contract check failed: missing, changed or non-local pinned release files. No files were modified.",
    );
    process.exitCode = 1;
  }
}
