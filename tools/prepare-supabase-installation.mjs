/**
 * Prepare the 139 documented, hash-pinned inputs after the eight-file foundation.
 * Run: node tools/prepare-supabase-installation.mjs (no arguments or credentials).
 * Writes only ignored .work reports, one atomic installation, one rollback rehearsal
 * and two local verification chunks. It executes no SQL and contacts no provider.
 * Requires reviewed-source-data-statements.json for the exact initialization/backfill
 * hashes; stops on changed sources, unsupported privilege scope or unreviewed data.
 * Never use its output on an already installed or partially installed database.
 */
import { readFile, writeFile, lstat, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scopeInstallPrivileges } from "./supabase-owner-context.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
if (process.argv.length > 2)
  throw new Error("This command accepts no arguments.");
await mkdir(path.join(root, ".work"), { recursive: true });
const document = await readFile(
  path.join(root, "docs/SUPABASE_REMAINING_INSTALLATION.md"),
  "utf8",
);
const entries = [
  ...document.matchAll(
    /\|\s*(\d+)\s*\|\s*\[[^\]]+\]\(\.\.\/(supabase\/(?:migrations|permissions)\/[^)]+\.sql)\)\s*\|\s*`([a-f0-9]{64})`/g,
  ),
].map((match) => ({
  order: Number(match[1]),
  file: match[2],
  sha256: match[3],
}));
if (
  entries.length !== 139 ||
  entries.some((entry, index) => entry.order !== index + 1)
) {
  throw new Error(
    "Expected all 139 inputs in the documented prerequisite order.",
  );
}

function splitStatements(sql) {
  const statements = [];
  let start = 0;
  for (let i = 0; i < sql.length; i++) {
    if (sql.startsWith("--", i)) {
      const end = sql.indexOf("\n", i + 2);
      i = end < 0 ? sql.length : end;
    } else if (sql.startsWith("/*", i)) {
      let depth = 1;
      i += 2;
      for (; i < sql.length && depth; i++) {
        if (sql.startsWith("/*", i)) {
          depth++;
          i++;
        } else if (sql.startsWith("*/", i)) {
          depth--;
          i++;
        }
      }
      if (depth) throw new Error("Unclosed SQL comment.");
      i--;
    } else if (sql[i] === "'" || sql[i] === '"') {
      const quote = sql[i];
      const escape =
        quote === "'" &&
        /[Ee]/.test(sql[i - 1] ?? "") &&
        !/[A-Za-z0-9_]/.test(sql[i - 2] ?? "");
      let closed = false;
      for (i++; i < sql.length; i++) {
        if (escape && sql[i] === "\\") i++;
        else if (sql[i] === quote) {
          if (sql[i + 1] === quote) i++;
          else {
            closed = true;
            break;
          }
        }
      }
      if (!closed) throw new Error("Unclosed SQL quote.");
    } else if (sql[i] === "$") {
      const tag = /^(?:\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/.exec(
        sql.slice(i),
      )?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        if (end < 0) throw new Error("Unclosed SQL dollar quote.");
        i = end + tag.length - 1;
      }
    } else if (sql[i] === ";") {
      statements.push(sql.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (
    sql
      .slice(start)
      .replace(/--[^\n]*(?:\n|$)/g, "")
      .trim()
  )
    throw new Error("Unexpected trailing SQL without a semicolon.");
  return statements;
}

function code(statement) {
  return statement
    .replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, "")
    .trim();
}

const report = {
  files: [],
  dangerous: [],
  directDataStatements: [],
  statements: 0,
  sourceBytes: 0,
  ownerScopedPrivileges: 0,
};
const chunks = [
  "-- Prepared atomic installation; no existing foundation file is rerun.",
  "BEGIN;",
  "SET LOCAL lock_timeout = '5s';",
  "SET LOCAL statement_timeout = '120s';",
  "SELECT app_auth_bridge.require_install_context(false);",
];
for (const entry of entries) {
  const absolute = path.resolve(root, entry.file);
  if (!absolute.startsWith(root) || !/\/00[0-9]{2}_/.test(entry.file))
    throw new Error("Unexpected SQL input path.");
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1048576)
    throw new Error("Unsafe source input.");
  const bytes = await readFile(absolute);
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256)
    throw new Error(`Source hash changed: ${entry.file}`);
  const statements = splitStatements(bytes.toString("utf8"));
  if (
    !/^BEGIN\s*;$/i.test(code(statements[0])) ||
    !/^COMMIT\s*;$/i.test(code(statements.at(-1)))
  ) {
    throw new Error(`Expected one outer BEGIN/COMMIT boundary: ${entry.file}`);
  }
  const body = statements.slice(1, -1);
  let effectiveRole = "operator";
  const scopedBody = [];
  for (const statement of body) {
    const text = code(statement);
    const scoped = scopeInstallPrivileges(statement, effectiveRole);
    if (scoped !== statement) report.ownerScopedPrivileges++;
    scopedBody.push(scoped);
    if (/^SET LOCAL ROLE stratum_migrator\s*;$/i.test(text))
      effectiveRole = "stratum_migrator";
    else if (/^RESET ROLE\s*;$/i.test(text)) effectiveRole = "operator";
    if (
      /^(?:DELETE|TRUNCATE|DROP\s+(?:TABLE|SCHEMA|DATABASE|ROLE))\b/i.test(
        text,
      ) ||
      /^ALTER\s+TABLE[\s\S]*\bDROP\s+COLUMN\b/i.test(text) ||
      /\bDISABLE\s+ROW\s+LEVEL\s+SECURITY\b/i.test(text)
    ) {
      report.dangerous.push({
        file: entry.file,
        kind: text.split(/\s+/).slice(0, 3).join(" "),
      });
    }
    if (/^(?:INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(text)) {
      report.directDataStatements.push({
        file: entry.file,
        kind: text.split(/\s+/)[0],
        sql: text,
        sha256: createHash("sha256").update(text).digest("hex"),
      });
    }
  }
  report.files.push({ ...entry, statements: body.length, bytes: bytes.length });
  report.statements += body.length;
  report.sourceBytes += bytes.length;
  chunks.push(
    `-- ${entry.order}: ${entry.file}; SHA256 ${entry.sha256}`,
    ...scopedBody,
    "RESET ROLE;",
  );
}
chunks.push(
  "SELECT app_auth_bridge.require_install_context(false);",
  "COMMIT;",
);
const batch = chunks.join("\n") + "\n";
report.batchBytes = Buffer.byteLength(batch);
report.batchSha256 = createHash("sha256").update(batch).digest("hex");
await writeFile(
  path.join(root, ".work/remaining-sql-preparation.json"),
  JSON.stringify(report, null, 2) + "\n",
);
const reviewFile = path.join(
  root,
  ".work/reviewed-source-data-statements.json",
);
const reviewExists = await lstat(reviewFile).then(
  () => true,
  (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  },
);
const reviewed = reviewExists
  ? JSON.parse(await readFile(reviewFile, "utf8"))
  : [];
const unreviewedData = report.directDataStatements.filter(
  (item) =>
    !reviewed.some(
      (entry) => entry.file === item.file && entry.sha256 === item.sha256,
    ),
);
if (report.dangerous.length || unreviewedData.length) {
  console.log(
    JSON.stringify({
      files: report.files.length,
      dangerous: report.dangerous,
      directDataStatements: report.directDataStatements.map(
        ({ file, kind }) => ({ file, kind }),
      ),
    }),
  );
  throw new Error(
    "Review flagged top-level operations before preparing an executable batch.",
  );
}
await writeFile(path.join(root, ".work/install-remaining-sql.sql"), batch);
if (!batch.endsWith("COMMIT;\n"))
  throw new Error("Missing final commit boundary.");
await writeFile(
  path.join(root, ".work/rehearse-remaining-sql.sql"),
  batch.slice(0, -8) + "ROLLBACK;\n",
);
// The existing local harness bounds each input to 1MiB and retains one connection.
// Two source chunks therefore share the same transaction during local verification.
const midpoint = Math.floor(chunks.length / 2);
await writeFile(
  path.join(root, ".work/install-remaining-sql-part1.sql"),
  chunks.slice(0, midpoint).join("\n") + "\n",
);
await writeFile(
  path.join(root, ".work/install-remaining-sql-part2.sql"),
  chunks.slice(midpoint).join("\n") + "\n",
);
console.log(
  JSON.stringify({
    files: report.files.length,
    statements: report.statements,
    sourceBytes: report.sourceBytes,
    batchBytes: report.batchBytes,
    changedDatabase: false,
  }),
);
