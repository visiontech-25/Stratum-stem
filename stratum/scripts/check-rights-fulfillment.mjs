/**
 * Operator-only structural evidence check: node scripts/check-rights-fulfillment.mjs private-receipts.json.
 * Reads one bounded nonsymlink JSON file within this app directory; prints finite issue names only.
 * Input holds opaque receipt UUIDs, not customer data or secrets. It contacts no provider, changes no
 * status and performs no deletion. Exit 0 means ready for independent review, 2 blocked, 1 invalid.
 */
import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewRightsFulfillment } from "../src/lib/rights-fulfillment.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
try {
  if (process.argv.length !== 3) throw new Error("One receipt manifest required.");
  const file = resolve(root, process.argv[2]);
  const within = (path) => {
    const local = relative(root, path);
    return local && local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
  };
  if (!within(file) || extname(file) !== ".json" || /(^|[\\/])\.env/i.test(file))
    throw new Error("Receipt manifest path refused.");
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536 || !within(await realpath(file)))
    throw new Error("Bounded regular manifest required.");
  const result = reviewRightsFulfillment(JSON.parse(await readFile(file, "utf8")));
  console.log(JSON.stringify(result));
  process.exitCode = result.state === "blocked" ? 2 : 0;
} catch {
  console.error(
    "Invalid evidence manifest; no private input is printed and no completion is claimed.",
  );
  process.exitCode = 1;
}
