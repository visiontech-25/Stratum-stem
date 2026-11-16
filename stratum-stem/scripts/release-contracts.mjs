// Explicit local release tooling. Never a consumer runtime dependency.
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = resolve(root, "contracts/v0.1.0");
const files = ["tokens.css", "foundation.json"];
const [command, output] = process.argv.slice(2);

if (command === "manifest" && !output) {
  const digests = {};
  for (const file of files) {
    const bytes = await readFile(resolve(releaseDir, file));
    digests[file] = createHash("sha256").update(bytes).digest("hex");
  }
  const manifest = {
    version: "0.1.0",
    owner: "stratum-stem-public",
    scope: "public-safe-m0",
    files: digests,
  };
  await writeFile(resolve(releaseDir, "release.json"), `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: "wx",
  });
  console.log("Created immutable local M0 contract release manifest.");
} else if (command === "copy" && output) {
  const target = resolve(output);
  const manifest = JSON.parse(await readFile(resolve(releaseDir, "release.json"), "utf8"));
  await mkdir(target, { recursive: true });
  for (const file of files) {
    const bytes = await readFile(resolve(releaseDir, file));
    if (createHash("sha256").update(bytes).digest("hex") !== manifest.files[file]) {
      throw new Error(
        "Source release differs from manifest; do not silently update an established release.",
      );
    }
    await writeFile(resolve(target, file), bytes, { flag: "wx" });
  }
  await writeFile(
    resolve(target, "release.json"),
    await readFile(resolve(releaseDir, "release.json")),
    { flag: "wx" },
  );
  console.log(
    "Copied reviewed public-safe M0 files to explicitly selected local consumer directory.",
  );
} else {
  console.error("Usage: node scripts/release-contracts.mjs manifest | copy <new-target-directory>");
  process.exitCode = 1;
}
