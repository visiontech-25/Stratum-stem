/** Restore the admin's three Brevo API-key placeholders without changing existing values. */
import { lstat, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

/**
 * Add missing billing, inquiry and invitation API-key fields before their sender fields.
 * @param {string} text UTF-8 dotenv text, with LF or CRLF line endings.
 * @returns {string} Text with blank missing fields; existing values and review flags are preserved.
 * @throws {Error} For missing/ambiguous anchors, duplicate key fields or a value-preservation failure;
 * errors contain field names only. This function performs no file or network operations.
 */
export function restoreBrevoApiFields(text) {
  const before = parseEnv(text);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  let result = text;
  for (const prefix of ["BILLING", "INQUIRY", "INVITATION"]) {
    const name = `${prefix}_BREVO_API_KEY`;
    const assignment = new RegExp(
      `^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=`,
      "gm",
    );
    if (Object.hasOwn(before, name)) {
      if ([...text.matchAll(assignment)].length !== 1)
        throw new Error(
          `Ambiguous assignment for ${name}; restoration refused.`,
        );
      continue;
    }
    const anchor = `${prefix}_SENDER_EMAIL`;
    const pattern = new RegExp(
      `^[ \\t]*(?:export[ \\t]+)?${anchor}[ \\t]*=`,
      "gm",
    );
    if (
      !Object.hasOwn(before, anchor) ||
      [...result.matchAll(pattern)].length !== 1
    )
      throw new Error(`Missing or ambiguous ${anchor}; restoration refused.`);
    result = result.replace(pattern, (match) => `${name}=${newline}${match}`);
  }
  const after = parseEnv(result);
  for (const name of Object.keys(before))
    if (after[name] !== before[name])
      throw new Error(`Preservation check failed for ${name}.`);
  for (const prefix of ["BILLING", "INQUIRY", "INVITATION"]) {
    const name = `${prefix}_BREVO_API_KEY`;
    if (!Object.hasOwn(before, name) && after[name] !== "")
      throw new Error(`Blank placeholder check failed for ${name}.`);
  }
  return result;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== "--apply")
      throw new Error(
        "Use --apply to restore blank fields in the two admin environment files.",
      );
    const workspace = fileURLToPath(new URL("../", import.meta.url));
    const prepared = [];
    for (const relative of ["stratum/.env.example", "stratum/.env.local"]) {
      const path = resolve(workspace, relative);
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink())
        throw new Error("Regular admin files are required.");
      const original = await readFile(path);
      const text = restoreBrevoApiFields(original.toString("utf8"));
      if (relative.endsWith(".env.example")) {
        const { validateBlankExample } =
          await import("../stratum/scripts/check-source.mjs");
        validateBlankExample(text);
      }
      prepared.push({ path, relative, original, text });
    }
    for (const item of prepared)
      if (!(await readFile(item.path)).equals(item.original))
        throw new Error("A file changed during preparation.");
    for (const item of prepared)
      if (!item.original.equals(Buffer.from(item.text)))
        await writeFile(item.path, item.text, "utf8");
    process.stdout.write(
      JSON.stringify({
        restoredFields: [
          "BILLING_BREVO_API_KEY",
          "INQUIRY_BREVO_API_KEY",
          "INVITATION_BREVO_API_KEY",
        ],
        files: prepared.map((item) => item.relative),
        existingValuesPreserved: true,
        reviewFlagsPreserved: true,
      }) + "\n",
    );
  } catch {
    process.stderr.write(
      "Brevo field restoration failed; private details withheld.\n",
    );
    process.exitCode = 1;
  }
}
