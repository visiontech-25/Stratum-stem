import { X509Certificate } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import postcss from "postcss";
import ts from "typescript";

const ignored = new Set([
  "node_modules",
  ".next",
  ".git",
  ".netlify",
  "out",
  "coverage",
  "playwright-report",
  "test-results",
]);
const extensions = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".json",
  ".css",
  ".md",
  ".toml",
  ".yaml",
  ".yml",
  ".html",
  ".map",
]);
const privilegedNames =
  /\b(?:SUPABASE_(?:SERVICE_ROLE_KEY|SECRET_KEY)|DATABASE_(?:URL|PASSWORD)|ADMIN_DEPLOY_HOOK|INVITATION_SECRET)\b/;
const privateMarkers =
  /Private Stratum Stem administration|stratum-private-admin|The workspace\s*(?:<[^>]*>\s*)*behind/;

export function validateManifest(manifest) {
  if (manifest.private !== true || manifest.packageManager !== "pnpm@12.16.1")
    throw new Error("Expected a private independent application and pinned package manager.");
  for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const version of Object.values(manifest[group] ?? {})) {
      if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))
        throw new Error(
          "Dependencies must use exact registry versions, never workspace, sibling or floating references.",
        );
    }
  }
  for (const script of Object.values(manifest.scripts ?? {})) {
    if (/(?:workspace:|file:|link:|\.\.[/\\](?:stratum|supabase|packages))/.test(script))
      throw new Error("Application scripts must not depend on a sibling checkout.");
  }
}

/** Exact nonsecret local setup defaults allowed in the versioned example; no credentials or approvals. */
export const SAFE_EXAMPLE_DEFAULTS = Object.freeze({
  APP_ORIGIN: "http://127.0.0.1:3001",
  PUBLIC_SITE_URL: "http://127.0.0.1:3000",
  SUPABASE_URL: "https://ualwfecuokvnwpshfudl.supabase.co",
  STAFF_RATE_LIMIT_REST_URL: "https://giving-tuna-125722.upstash.io",
  PAYMENT_CUSTOMER_SUPABASE_URL: "https://ualwfecuokvnwpshfudl.supabase.co",
  PAYSTACK_CHECKOUT_SUPABASE_URL: "https://ualwfecuokvnwpshfudl.supabase.co",
  CUSTOMER_SUPABASE_URL: "https://ualwfecuokvnwpshfudl.supabase.co",
  CREDENTIAL_SUPABASE_URL: "https://ualwfecuokvnwpshfudl.supabase.co",
  PAYMENT_CUSTOMER_BUDGET_NAMESPACE: "stratum-local-payment-budget",
  PAYMENT_CUSTOMER_PUBLIC_FENCE_NAMESPACE: "stratum-local-payment-fence",
  PAYSTACK_CHECKOUT_BUDGET_NAMESPACE: "stratum-local-checkout-budget",
  PAYSTACK_CHECKOUT_PUBLIC_FENCE_NAMESPACE: "stratum-local-checkout-fence",
  CUSTOMER_BUDGET_NAMESPACE: "stratum-local-customer-budget",
  CUSTOMER_PUBLIC_FENCE_NAMESPACE: "stratum-local-customer-fence",
  CREDENTIAL_BUDGET_NAMESPACE: "stratum-local-credential-budget",
  CREDENTIAL_PUBLIC_FENCE_NAMESPACE: "stratum-local-credential-fence",
  BILLING_DELIVERY_RATE_LIMIT_REST_URL: "https://giving-tuna-125722.upstash.io",
  BILLING_EVIDENCE_RATE_LIMIT_REST_URL: "https://giving-tuna-125722.upstash.io",
  CACHE_DELIVERY_RATE_LIMIT_REST_URL: "https://giving-tuna-125722.upstash.io",
  INQUIRY_RATE_LIMIT_REST_URL: "https://giving-tuna-125722.upstash.io",
  PAYSTACK_WEBHOOK_RATE_LIMIT_REST_URL: "https://giving-tuna-125722.upstash.io",
  PAYMENT_CUSTOMER_REDIS_URL: "https://giving-tuna-125722.upstash.io",
  PAYSTACK_CHECKOUT_REDIS_URL: "https://giving-tuna-125722.upstash.io",
  CUSTOMER_REDIS_URL: "https://giving-tuna-125722.upstash.io",
  CREDENTIAL_REDIS_URL: "https://giving-tuna-125722.upstash.io",
  BILLING_ORGANISATION_CONTACT_EMAIL: "visiontech072025@gmail.com",
  INQUIRY_ORGANISATION_CONTACT_EMAIL: "visiontech072025@gmail.com",
  INVITATION_ORGANISATION_CONTACT_EMAIL: "visiontech072025@gmail.com",
  INQUIRY_PUBLIC_ORIGIN: "http://127.0.0.1:3000",
  BILLING_PERIOD_RULE: "reviewed_explicit_calendar_month",
  PAYSTACK_DOMAIN: "test",
  ADMIN_RUNTIME_MODEL: "isolated",
});

// The shared endpoint and public CA are configuration, while LOGIN passwords remain local secrets.
function sharedSqlExampleDefault(name, raw) {
  if (!["SUPABASE_DATABASE_URL", "SUPABASE_DATABASE_CA_PEM"].includes(name)) return false;
  try {
    const value = parseEnv(`${name}=${raw}`)[name];
    if (name === "SUPABASE_DATABASE_URL") {
      const url = new URL(value);
      return (
        raw === value &&
        url.protocol === "postgresql:" &&
        Boolean(url.hostname) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        /^\/[A-Za-z0-9_-]+$/.test(url.pathname)
      );
    }
    const pem = value.replace(/\\r\\n|\\n|\r\n/g, "\n").trim();
    return (
      /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+\n-----END CERTIFICATE-----$/.test(pem) &&
      new X509Certificate(pem).ca
    );
  } catch {
    return false;
  }
}

/** Validate example text: unique fields with blanks, false reviews, safe defaults or shared SQL configuration.
 * @param text UTF-8 dotenv template; shared SQL accepts a credential-free endpoint and a public CA
 * with quoted escaped newlines. Passwords, other credentials, unknown values and true reviews are prohibited.
 * @throws Error with no values when a template violates the allowlist. Returns undefined on success.
 */
export function validateBlankExample(text) {
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (
      !match ||
      names.has(match[1]) ||
      privilegedNames.test(match[1]) ||
      /(?:^|_)RESEND_/.test(match[1]) ||
      (match[2] !== "" &&
        !(match[1].endsWith("_REVIEWED") && match[2] === "false") &&
        !sharedSqlExampleDefault(match[1], match[2]) &&
        !(match[1] === "STAFF_TURNSTILE_SITE_KEY" && /^0x[A-Za-z0-9_-]{18,126}$/.test(match[2])) &&
        !(
          Object.hasOwn(SAFE_EXAMPLE_DEFAULTS, match[1]) &&
          SAFE_EXAMPLE_DEFAULTS[match[1]] === match[2]
        ))
    )
      throw new Error(
        "Environment examples require unique, nonprivileged fields and allowlisted nonsecret defaults; credentials, obsolete Resend fields and true reviews are prohibited.",
      );
    names.add(match[1]);
  }
  if (names.size === 0) throw new Error("Environment example is missing its configuration fields.");
}

export function validateLocalImports(text, file, root) {
  const specifiers = [];
  if (extname(file) === ".css") {
    postcss.parse(text, { from: file }).walkAtRules("import", (rule) => {
      const match = /^(?:url\(\s*)?["']([^"']+)["']/.exec(rule.params);
      if (match) specifiers.push(match[1]);
    });
  } else {
    // Parse actual code: sample imports inside test strings or comments are not dependencies.
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      ) {
        specifiers.push(node.moduleSpecifier.text);
      } else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        node.moduleReference.expression &&
        ts.isStringLiteralLike(node.moduleReference.expression)
      ) {
        specifiers.push(node.moduleReference.expression.text);
      } else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0])
      ) {
        specifiers.push(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const specifier of specifiers) {
    if (!specifier.startsWith(".") && !isAbsolute(specifier)) continue;
    const target = resolve(dirname(file), specifier);
    const path = relative(root, target);
    if (
      path === ".." ||
      path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
      isAbsolute(path)
    ) {
      throw new Error("Import escapes the independent application root.");
    }
  }
}

/** Detects known credential shapes in source/artifact text; a PEM label alone contains no key.
 * @param {string} text File contents, never logged.
 * @returns {boolean} Whether recognizable secret material is present; not a complete secret audit.
 */
export function containsSecret(text) {
  return (
    /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:\s|\\[rn])*[A-Za-z0-9+/]{8,}/.test(
      text,
    ) ||
    /\bsb_secret_[A-Za-z0-9_-]{16,}\b/.test(text) ||
    /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/.test(text) ||
    /\bAKIA[A-Z0-9]{16}\b/.test(text) ||
    [...text.matchAll(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g)].some(([token]) => {
      try {
        return (
          JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).role ===
          "service_role"
        );
      } catch {
        return false;
      }
    })
  );
}

/** Finds private application markers or privileged variable references outside comments/regex patterns.
 * @param {string} text Source/artifact contents, never logged.
 * @param {string} file Filename used to recognize JavaScript/TypeScript; other formats stay textual.
 * @returns {boolean} Whether forbidden runtime text is present. Regexes carry rejection patterns,
 * not environment access; credential material inside them is still checked by containsSecret.
 */
export function containsPrivateRuntimeText(text, file) {
  if (privateMarkers.test(text)) return true;
  if (file.endsWith(".map")) {
    // Decode each original source instead of treating escaped regex text as environment access.
    const map = JSON.parse(text);
    return (
      (map.sourcesContent ?? []).some(
        (source, index) =>
          typeof source === "string" &&
          containsPrivateRuntimeText(source, map.sources?.[index] ?? "source.js"),
      ) ||
      (map.sections ?? []).some((section) =>
        containsPrivateRuntimeText(JSON.stringify(section.map), "section.map"),
      )
    );
  }
  if (!/\.(?:[cm]?js|tsx?)$/.test(file)) return privilegedNames.test(text);
  text = ts
    .createPrinter({ removeComments: true })
    .printFile(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const patterns = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral)
      patterns.push([node.getStart(source), node.end]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const [start, end] of patterns.reverse())
    text = text.slice(0, start) + " ".repeat(end - start) + text.slice(end);
  return privilegedNames.test(text);
}

async function filesIn(directory, source = true, artifactRoot = false) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (
      (source && ignored.has(entry.name)) ||
      // Next keeps development/compiler caches and external package links beside production output.
      (artifactRoot && entry.isDirectory() && !["server", "static"].includes(entry.name)) ||
      (entry.name.startsWith(".env") && entry.name !== ".env.example")
    )
      continue;
    const path = resolve(directory, entry.name);
    if (entry.isSymbolicLink() || (await lstat(path)).isSymbolicLink())
      throw new Error("Scan refuses non-local source or artifact links.");
    if (entry.isDirectory()) files.push(...(await filesIn(path, source)));
    else if (extensions.has(extname(entry.name)) || entry.name === ".env.example") files.push(path);
  }
  return files;
}

export async function checkSource(root, artifacts = false) {
  const manifest = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  validateManifest(manifest);
  validateBlankExample(await readFile(resolve(root, ".env.example"), "utf8"));
  const publicApp = manifest.name === "stratum-stem-public";
  if (artifacts) await readFile(resolve(root, ".next", "BUILD_ID"), "utf8");
  const files = await filesIn(artifacts ? resolve(root, ".next") : root, !artifacts, artifacts);
  for (const file of files) {
    const text = await readFile(file, "utf8");
    const path = relative(root, file).replaceAll("\\", "/");
    if (containsSecret(text))
      throw new Error(`Secret-pattern scan failed in ${path}; matched values are withheld.`);
    if (!artifacts && /\.(?:[cm]?js|tsx?|css)$/.test(file)) validateLocalImports(text, file, root);
    const runtime = artifacts || path.startsWith("src/") || path.startsWith("next.config.");
    if (publicApp && runtime && containsPrivateRuntimeText(text, file))
      throw new Error(
        `Public/private boundary scan failed in ${path}; matched values are withheld.`,
      );
  }
  return files.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  try {
    console.log(
      `${await checkSource(root, process.argv.includes("--artifacts"))} local files passed independent-boundary and known-secret-pattern checks. This is not a comprehensive security audit.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error && !error.message.includes("ENOENT")
        ? error.message
        : "Source/artifact check failed: required local files are missing.",
    );
    process.exitCode = 1;
  }
}
