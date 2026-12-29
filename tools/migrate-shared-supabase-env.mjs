/** Migrate the two ignored local environments to the shared Supabase SQL inventory; never log values. */
import { execFileSync } from "node:child_process";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

class MigrationError extends Error {}

function requireSetting(condition, reason) {
  if (!condition) throw new MigrationError(reason);
}

// Keep existing quoted/multiline assignments intact, including unrelated secrets and inline comments.
function assignments(text) {
  const values = parseEnv(text);
  const raw = new Map();
  const comments = [];
  let position = 0;
  while (position < text.length) {
    let end = text.indexOf("\n", position);
    if (end < 0) end = text.length;
    const line = text.slice(position, end).replace(/\r$/, "");
    if (!line.trim() || line.trim().startsWith("#")) {
      if (line.trim().startsWith("#")) comments.push(line);
    } else {
      const name =
        /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/.exec(
          line,
        )?.[1];
      requireSetting(
        name && !raw.has(name),
        "Local environment contains an invalid or duplicate assignment.",
      );
      while (true) {
        const candidate = text.slice(position, end).replace(/\r$/, "");
        const parsed = parseEnv(candidate);
        if (Object.keys(parsed).length === 1 && parsed[name] === values[name]) {
          raw.set(name, candidate);
          break;
        }
        requireSetting(
          end < text.length,
          "Local environment contains an unsupported multiline assignment.",
        );
        end = text.indexOf("\n", end + 1);
        if (end < 0) end = text.length;
      }
    }
    position = end < text.length ? end + 1 : end;
  }
  requireSetting(
    raw.size === Object.keys(values).length,
    "Local environment assignments could not be preserved.",
  );
  return { values, raw, comments };
}

function setting(name, value) {
  // Next expands dollars even in single quotes; escape them while retaining literal backslashes.
  const escaped = value.replace(/\$/g, "\\$");
  const quote = ["'", "`", '"'].find(
    (character) =>
      !value.includes(character) &&
      (character !== '"' || !/\\[nr]/.test(value)),
  );
  requireSetting(
    quote,
    `Cannot safely quote ${name}; update that setting manually without changing its value.`,
  );
  return `${name}=${quote}${escaped}${quote}`;
}

function endpoint(value, credentials) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new MigrationError(
      "A database endpoint is malformed; no files were changed.",
    );
  }
  requireSetting(
    url.protocol === "postgresql:" &&
      url.hostname &&
      !url.search &&
      !url.hash &&
      /^\/[A-Za-z0-9_-]+$/.test(url.pathname) &&
      (credentials
        ? url.username && url.password
        : !url.username && !url.password),
    "Database endpoints must use PostgreSQL with the expected credential boundary and no URL options.",
  );
  return url;
}

/** Shorten a safe template to shared deployment inputs, required sign-in fields and optional integrations.
 * @param {string} template Credential-free example; its retained assignments are copied verbatim.
 * @param {Record<string, string>} aliases Obsolete parser names mapped to the single deployment input.
 * @param {{publicSite?: boolean, retired?: string[]}} options Retired unused names and application selection.
 * @returns {string} Compact template preserving line endings and every retained value; performs no writes.
 * @throws Error with fixed explanations if duplicate or malformed assignments cannot be preserved.
 */
export function compactEnvironmentTemplate(template, aliases, options = {}) {
  const existing = assignments(template);
  const retired = new Set(options.retired ?? []);
  const raw = new Map([...existing.raw].filter(([name]) => !Object.hasOwn(aliases, name) && !retired.has(name)));
  const sharedName = options.publicSite ? "ADMIN_API_ORIGIN" : "PUBLIC_SITE_URL";
  if (!raw.has(sharedName)) raw.set(sharedName, `${sharedName}=http://127.0.0.1:${options.publicSite ? 3001 : 3000}`);
  const required = options.publicSite
    ? ["NEXT_PUBLIC_APP_ORIGIN", "ADMIN_API_ORIGIN", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY", "ACCOUNT_TURNSTILE_SECRET", "ACCOUNT_CSRF_SECRET", "ACCOUNT_RATE_LIMIT_REST_URL", "ACCOUNT_RATE_LIMIT_REST_TOKEN", "ACCOUNT_ABUSE_NAMESPACE", "ACCOUNT_TRUSTED_NETWORK_HEADER"]
    : ["APP_ORIGIN", "PUBLIC_SITE_URL", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_DATABASE_URL", "SUPABASE_DATABASE_CA_PEM", "STAFF_TURNSTILE_SITE_KEY", "STAFF_CSRF_SECRET", "STAFF_DATABASE_USER", "STAFF_DATABASE_PASSWORD", "STAFF_RATE_LIMIT_REST_URL", "STAFF_RATE_LIMIT_REST_TOKEN", "ADMIN_RUNTIME_MODEL"];
  const lines = ["# Local setup: copy to .env.local; keep credentials private.", "# Sources and formats: ../docs/ENV_VARIABLE_REFERENCE.md", "# Review switches: src/lib/runtime-reviews.json (not environment variables).", "", "# Required for sign-in and shared deployment connections"];
  for (const name of required) {
    if (raw.has(name)) { lines.push(raw.get(name)); raw.delete(name); }
  }
  lines.push("", "# Optional integrations: fill the section only when configuring that workflow.");
  let section;
  for (const [name, assignment] of raw) {
    const next = name.split("_")[0];
    if (next !== section) { lines.push("", `# ${next}`); section = next; }
    lines.push(assignment);
  }
  return lines.join(template.includes("\r\n") ? "\r\n" : "\n") + (template.includes("\r\n") ? "\r\n" : "\n");
}

/** Prepare a dotenv document with one SQL endpoint/CA and each capability's original restricted login.
 * @param {string} text Existing local dotenv text; values and review flags are private and never logged.
 * @param {string} template Blank/safe example text defining the new field and section order.
 * @param {readonly string[]} capabilities Declared uppercase capability prefixes from the admin runtime.
 * @param {{publicSite?: boolean, previousTemplate?: string, reviews?: Record<string, boolean>, aliases?: Record<string,string>, retired?: string[]}} options Public files exclude SQL authority;
 * previousTemplate identifies old inventory comments so user notes can be retained separately.
 * @returns {string} Updated text preserving line endings and unrelated raw assignments; missing credentials stay blank.
 * Blank/missing public staff/account Turnstile site keys inherit the known nonsecret template default;
 * an existing different widget key and all provider secrets remain unchanged. With reviews supplied,
 * obsolete environment review fields move only after their decisions match the versioned policy.
 * @throws {Error} With setting names/reasons only for conflicting endpoints/CAs/logins, unsupported quoting,
 * duplicate assignments, undeclared SQL fields or SQL authority in the public environment. Performs no file writes.
 */
export function migrateSupabaseEnvironment(
  text,
  template,
  capabilities,
  options = {},
) {
  const local = assignments(text);
  const example = assignments(template);
  const rewritten = new Map(local.raw);
  const consolidated = new Set();
  for (const [name, source] of Object.entries(options.aliases ?? {})) {
    requireSetting(Object.hasOwn(example.values, source) && !Object.hasOwn(example.values, name), "Shared deployment inventory is invalid.");
    const candidate = local.values[name];
    if (candidate) {
      const canonicalRaw = rewritten.get(source);
      const canonical = canonicalRaw ? parseEnv(canonicalRaw)[source] : "";
      requireSetting(!canonical || canonical === candidate, `Shared deployment values differ for ${name} and ${source}; no files were changed.`);
      if (!canonical) rewritten.set(source, local.raw.get(name).replace(new RegExp(`^([ \\t]*(?:export[ \\t]+)?)${name}([ \\t]*=)`), `$1${source}$2`));
    }
    consolidated.add(name);
  }
  const retired = new Set(options.retired ?? []);
  const movedReviews = new Set();
  if (options.reviews)
    for (const [name, value] of Object.entries(local.values)) {
      if (!name.endsWith("_REVIEWED") || Object.hasOwn(example.values, name))
        continue;
      requireSetting(
        Object.hasOwn(options.reviews, name) &&
          typeof options.reviews[name] === "boolean" &&
          ["", "false", "true"].includes(value) &&
          options.reviews[name] === (value === "true"),
        `Review decision must be preserved in runtime-reviews.json before moving ${name}.`,
      );
      movedReviews.add(name);
    }
  const publicDefaultsAdded = new Set();
  // Only these public widget keys may fill a blank assignment from an example.
  for (const name of [
    "STAFF_TURNSTILE_SITE_KEY",
    "NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY",
  ]) {
    if (
      !local.values[name] &&
      /^[A-Za-z0-9_-]{20,128}$/.test(example.values[name] ?? "")
    ) {
      rewritten.set(name, example.raw.get(name));
      publicDefaultsAdded.add(name);
    }
  }
  const legacyNames = new Set(
    capabilities.flatMap((prefix) => [
      `${prefix}_DATABASE_URL`,
      `${prefix}_DATABASE_CA_PEM`,
    ]),
  );
  const databaseNames = Object.keys(local.values).filter((name) =>
    /_DATABASE_(?:URL|CA_PEM|USER|PASSWORD)$/.test(name),
  );
  if (options.publicSite) {
    requireSetting(
      databaseNames.every((name) => !local.values[name]),
      "SQL endpoint, CA and LOGIN settings belong only in the admin environment.",
    );
  } else {
    let sharedEndpoint = local.values.SUPABASE_DATABASE_URL
      ? endpoint(local.values.SUPABASE_DATABASE_URL, false).href
      : "";
    let caName = local.values.SUPABASE_DATABASE_CA_PEM
      ? "SUPABASE_DATABASE_CA_PEM"
      : undefined;
    const normalizeCa = (value) =>
      value.replace(/\\r\\n|\\n|\r\n/g, "\n").trim();
    // Prefer the existing staff connection when selecting the shared defaults; compare every other value.
    const ordered = [
      "STAFF",
      ...capabilities.filter((prefix) => prefix !== "STAFF"),
    ];
    for (const prefix of ordered) {
      const urlName = `${prefix}_DATABASE_URL`;
      const certificateName = `${prefix}_DATABASE_CA_PEM`;
      if (local.values[urlName]) {
        const url = endpoint(local.values[urlName], true);
        const user = decodeURIComponent(url.username);
        const password = decodeURIComponent(url.password);
        url.username = "";
        url.password = "";
        requireSetting(
          !sharedEndpoint || sharedEndpoint === url.href,
          "Configured database endpoints differ; choose the intended shared endpoint before migrating.",
        );
        sharedEndpoint ||= url.href;
        for (const [name, value] of [
          [`${prefix}_DATABASE_USER`, user],
          [`${prefix}_DATABASE_PASSWORD`, password],
        ]) {
          requireSetting(
            !local.values[name] ||
              local.values[name].replace(/\\\$/g, "$") === value,
            `Existing split and URL credentials conflict for ${name}.`,
          );
          if (!local.values[name]) rewritten.set(name, setting(name, value));
        }
      }
      if (local.values[certificateName]) {
        requireSetting(
          !caName ||
            normalizeCa(local.values[caName]) ===
              normalizeCa(local.values[certificateName]),
          "Configured database certificates differ; choose the trusted shared CA before migrating.",
        );
        caName ||= certificateName;
      }
    }
    if (sharedEndpoint)
      rewritten.set(
        "SUPABASE_DATABASE_URL",
        `SUPABASE_DATABASE_URL=${sharedEndpoint}`,
      );
    if (caName)
      rewritten.set(
        "SUPABASE_DATABASE_CA_PEM",
        local.raw.get(caName).replace(caName, "SUPABASE_DATABASE_CA_PEM"),
      );
  }
  const extraNames = Object.keys(local.values).filter(
    (name) =>
      !Object.hasOwn(example.values, name) &&
      !legacyNames.has(name) &&
      !movedReviews.has(name) &&
      !consolidated.has(name) &&
      !retired.has(name),
  );
  requireSetting(
    extraNames.every(
      (name) => !/_DATABASE_(?:URL|CA_PEM|USER|PASSWORD)$/.test(name),
    ),
    "An undeclared SQL setting cannot be migrated to the shared connection.",
  );
  const ending = text.includes("\r\n") ? "\r\n" : "\n";
  const exampleLines = template.split(/\r?\n/);
  const oldComments = new Set((options.previousTemplate ?? "").split(/\r?\n/));
  const notesHeading =
    "# Retained local notes; configuration sections above follow .env.example.";
  const extraHeading =
    "# Existing local-only settings; preserved without adding application configuration.";
  const notes = [...new Set(local.comments)].filter(
    (line) =>
      line !== notesHeading &&
      line !== extraHeading &&
      !exampleLines.includes(line) &&
      !oldComments.has(line),
  );
  let result = exampleLines
    .map((line) => {
      const name = /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
      return name ? (rewritten.get(name) ?? line) : line;
    })
    .join(ending);
  if (notes.length)
    result += `${result.endsWith(ending) ? "" : ending}${ending}${notesHeading}${ending}${notes.join(ending)}${ending}`;
  if (extraNames.length)
    result += `${result.endsWith(ending) ? "" : ending}${ending}${extraHeading}${ending}${extraNames.map((name) => local.raw.get(name)).join(ending)}${ending}`;
  const prepared = assignments(result);
  requireSetting(
    JSON.stringify([...prepared.raw.keys()]) ===
      JSON.stringify([...example.raw.keys(), ...extraNames]),
    "Prepared environment does not match its example inventory and preserved local-only settings.",
  );
  for (const [name, raw] of local.raw) {
    if (
      !legacyNames.has(name) &&
      !name.startsWith("SUPABASE_DATABASE_") &&
      !publicDefaultsAdded.has(name) &&
      !movedReviews.has(name) &&
      !consolidated.has(name) &&
      !retired.has(name) &&
      !(Object.values(options.aliases ?? {}).includes(name) && !local.values[name])
    ) {
      requireSetting(
        prepared.raw.get(name) === raw,
        `Migration could not preserve ${name}.`,
      );
    }
  }
  return result;
}

async function document(path) {
  requireSetting(
    !(await lstat(path)).isSymbolicLink(),
    "Environment migration refuses symbolic links.",
  );
  const bytes = await readFile(path);
  requireSetting(
    !(bytes[0] === 0xfe && bytes[1] === 0xff),
    "Environment migration does not support UTF-16 big-endian files.",
  );
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8";
  const bomLength =
    encoding === "utf16le"
      ? 2
      : bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))
        ? 3
        : 0;
  return {
    bytes,
    encoding,
    bom: bytes.subarray(0, bomLength),
    text: bytes.subarray(bomLength).toString(encoding),
  };
}

async function run() {
  const [mode = "--check", ...extra] = process.argv.slice(2);
  requireSetting(
    ["--check", "--apply"].includes(mode) && !extra.length,
    "Use --check or --apply; no environment values are accepted as arguments.",
  );
  const workspace = fileURLToPath(new URL("../", import.meta.url));
  const require = createRequire(resolve(workspace, "stratum/package.json"));
  const ts = require("typescript");
  const source = await readFile(
    resolve(workspace, "stratum/src/lib/supabase-database-configuration.ts"),
    "utf8",
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const { DATABASE_CAPABILITIES } = await import(
    `data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`
  );
  const prepared = [];
  for (const application of ["stratum", "stratum-stem"]) {
    const path = resolve(workspace, application, ".env.local");
    const local = await document(path);
    const template = await document(
      resolve(workspace, application, ".env.example"),
    );
    const checker = await import(
      new URL(`../${application}/scripts/check-source.mjs`, import.meta.url)
    );
    checker.validateBlankExample(template.text);
    const aliases = JSON.parse(await readFile(resolve(workspace, application, "src/lib/runtime-aliases.json"), "utf8"));
    // These legacy fields have no publication/operation consumer; the owner requested their removal.
    const retired = application === "stratum-stem" ? ["PUBLIC_WHATSAPP_URL", "PUBLIC_WHATSAPP_ENABLED", "PUBLIC_CONTACT_PHONE", "PUBLIC_CONTACT_LOCATION", "UPSTASH_REDIS_REST_TOKEN"] : [];
    const compactTemplate = compactEnvironmentTemplate(template.text, aliases, { publicSite: application === "stratum-stem", retired });
    checker.validateBlankExample(compactTemplate);
    const previousTemplate = execFileSync(
      "git",
      ["show", `HEAD:${application}/.env.example`],
      {
        cwd: workspace,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    const text = migrateSupabaseEnvironment(
      local.text,
      compactTemplate,
      DATABASE_CAPABILITIES,
      {
        publicSite: application === "stratum-stem",
        previousTemplate: `${previousTemplate}\n${template.text}`,
        aliases,
        retired,
        reviews: JSON.parse(
          await readFile(
            resolve(workspace, application, "src/lib/runtime-reviews.json"),
            "utf8",
          ),
        ),
      },
    );
    const bytes = Buffer.concat([local.bom, Buffer.from(text, local.encoding)]);
    const templateBytes = Buffer.concat([template.bom, Buffer.from(compactTemplate, template.encoding)]);
    prepared.push({ application, path, local, bytes, template, templateBytes });
  }
  // Preflight both files before the first write so configuration conflicts never leave a partial migration.
  for (const item of prepared)
  {
    requireSetting(
      (await readFile(item.path)).equals(item.local.bytes),
      "A local environment changed during migration; retry after the edit is complete.",
    );
    requireSetting((await readFile(resolve(workspace, item.application, ".env.example"))).equals(item.template.bytes), "An example changed during migration; retry after the edit is complete.");
  }
  for (const item of prepared) {
    const changed = !item.bytes.equals(item.local.bytes);
    if (mode === "--apply" && changed) {
      await writeFile(item.path, item.bytes);
      requireSetting(
        (await readFile(item.path)).equals(item.bytes),
        "A migrated environment could not be verified on disk.",
      );
    }
    const templateChanged = !item.templateBytes.equals(item.template.bytes);
    if (mode === "--apply" && templateChanged) await writeFile(resolve(workspace, item.application, ".env.example"), item.templateBytes);
    const localNames = Object.keys(
      parseEnv(
        item.bytes
          .subarray(item.local.bom.length)
          .toString(item.local.encoding),
      ),
    );
    const templateNames = Object.keys(
      parseEnv(item.templateBytes.subarray(item.template.bom.length).toString(item.template.encoding)),
    );
    console.log(
      JSON.stringify({
        application: item.application,
        mode,
        changed,
        templateChanged,
        credentialsPreserved: true,
        reviewsPreserved: true,
        sharedSqlSettings: item.application === "stratum" ? 2 : 0,
        templateFields: templateNames.length,
        localFields: localNames.length,
        remainingReviewFields: localNames.filter((name) => name.endsWith("_REVIEWED")).length,
        localLines: item.bytes.subarray(item.local.bom.length).toString(item.local.encoding).split(/\r?\n/).length,
        localNoteLines: assignments(item.bytes.subarray(item.local.bom.length).toString(item.local.encoding)).comments.length,
        missingNames: templateNames.filter(
          (name) => !localNames.includes(name),
        ),
        localOnlyNames: localNames.filter(
          (name) => !templateNames.includes(name),
        ),
      }),
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await run();
  } catch (error) {
    const code = ["EPERM", "EACCES", "ENOENT"].includes(error?.code)
      ? ` (${error.code})`
      : "";
    process.stderr.write(
      (error instanceof MigrationError
        ? error.message
        : `Shared Supabase environment migration failed${code}; private details withheld.`) +
        "\n",
    );
    process.exitCode = 1;
  }
}
