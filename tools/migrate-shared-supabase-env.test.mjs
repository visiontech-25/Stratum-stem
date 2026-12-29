import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compactEnvironmentTemplate, migrateSupabaseEnvironment } from "./migrate-shared-supabase-env.mjs";

const workspace = fileURLToPath(new URL("../", import.meta.url));
const capabilities = ["STAFF", "CUSTOMER"];
const sharedEndpoint =
  "postgresql://database.example.invalid:5432/synthetic_database";
const certificate =
  "-----BEGIN CERTIFICATE-----\nSYNTHETIC-NOT-A-CERTIFICATE\n-----END CERTIFICATE-----";
const template =
  "# Shared database\nSUPABASE_DATABASE_URL=\nSUPABASE_DATABASE_CA_PEM=\nSTAFF_DATABASE_USER=\nSTAFF_DATABASE_PASSWORD=\nCUSTOMER_DATABASE_USER=\nCUSTOMER_DATABASE_PASSWORD=\nSTAFF_AUTH_SCHEMA_REVIEWED=false\nOTHER_SECRET=\n";
const legacy = (
  prefix,
  password = "synthetic-password",
  endpoint = sharedEndpoint,
) => {
  const url = new URL(endpoint);
  url.username = `${prefix.toLowerCase()}_synthetic_login.project-ref`;
  url.password = encodeURIComponent(password);
  return `${prefix}_DATABASE_URL=${url.href}\n${prefix}_DATABASE_CA_PEM='${certificate}'\n`;
};

test("consolidates matching connections and keeps raw credentials, rejecting conflicting deployment values", () => {
  const example = "PUBLIC_SITE_URL=\nSUPABASE_PUBLISHABLE_KEY=\nPRIVATE_TOKEN=\n";
  const credential = "SUPABASE_PUBLISHABLE_KEY='synthetic # public key' # preserve raw";
  const local = `${credential}\nCUSTOMER_SUPABASE_PUBLISHABLE_KEY='synthetic # public key'\nCUSTOMER_APP_ORIGIN=https://public.example.invalid\nPRIVATE_TOKEN='synthetic private'\n`;
  const options = { publicSite: true, aliases: { CUSTOMER_APP_ORIGIN: "PUBLIC_SITE_URL", CUSTOMER_SUPABASE_PUBLISHABLE_KEY: "SUPABASE_PUBLISHABLE_KEY" } };
  const result = migrateSupabaseEnvironment(local, example, [], options);
  assert.deepEqual(Object.keys(parseEnv(result)).sort(), ["PUBLIC_SITE_URL", "SUPABASE_PUBLISHABLE_KEY", "PRIVATE_TOKEN"].sort());
  assert.equal(parseEnv(result).PUBLIC_SITE_URL, "https://public.example.invalid");
  assert.ok(result.includes(credential));
  assert.equal(migrateSupabaseEnvironment(result, example, [], options), result);
  assert.throws(() => migrateSupabaseEnvironment(`${local}PUBLIC_SITE_URL=https://different.example.invalid\n`, example, [], options), {message: "Shared deployment values differ for CUSTOMER_APP_ORIGIN and PUBLIC_SITE_URL; no files were changed."});
});

test("compact examples remove repeated and retired fields, preserve line endings and put sign-in first", () => {
  const original = "# Old long notes\r\nACCOUNT_PAYMENT_BACKEND_ORIGIN=\r\nACCOUNT_PAYMENT_INGRESS_KEY=\r\nNEXT_PUBLIC_APP_ORIGIN=http://127.0.0.1:3000\r\nPUBLIC_WHATSAPP_ENABLED=false\r\n";
  const aliases = { ACCOUNT_PAYMENT_BACKEND_ORIGIN: "ADMIN_API_ORIGIN" };
  const options = {publicSite: true, retired: ["PUBLIC_WHATSAPP_ENABLED"]};
  const result = compactEnvironmentTemplate(original, aliases, options);
  assert.equal(/(?<!\r)\n/.test(result), false);
  assert.deepEqual(Object.keys(parseEnv(result)).sort(), ["NEXT_PUBLIC_APP_ORIGIN", "ADMIN_API_ORIGIN", "ACCOUNT_PAYMENT_INGRESS_KEY"].sort());
  assert.ok(result.indexOf("NEXT_PUBLIC_APP_ORIGIN=") < result.indexOf("ACCOUNT_PAYMENT_INGRESS_KEY="));
  assert.equal(compactEnvironmentTemplate(result, aliases, options), result);
  const migrated = migrateSupabaseEnvironment(original, result, [], {...options, aliases, previousTemplate: original});
  assert.equal(migrated.includes("Old long notes"), false);
  assert.equal(parseEnv(migrated).PUBLIC_WHATSAPP_ENABLED, undefined);
});

test("merges legacy endpoints and multiline CA once while preserving each login, reviews and raw unrelated values", () => {
  const unrelated =
    'OTHER_SECRET="synthetic private value # with a comment" # retained inline note';
  const text =
    legacy("STAFF") +
    legacy("CUSTOMER", "synthetic-customer-password") +
    `STAFF_AUTH_SCHEMA_REVIEWED=false\n${unrelated}\nLOCAL_ONLY_SECRET=synthetic-existing-setting\n# Operator note\n`;
  const result = migrateSupabaseEnvironment(text, template, capabilities);
  const values = parseEnv(result);
  assert.equal(values.SUPABASE_DATABASE_URL, sharedEndpoint);
  assert.equal(values.SUPABASE_DATABASE_CA_PEM, certificate);
  assert.equal(values.STAFF_DATABASE_USER, "staff_synthetic_login.project-ref");
  assert.equal(
    values.CUSTOMER_DATABASE_PASSWORD,
    "synthetic-customer-password",
  );
  assert.equal(values.STAFF_AUTH_SCHEMA_REVIEWED, "false");
  assert.equal(values.LOCAL_ONLY_SECRET, "synthetic-existing-setting");
  assert.ok(result.includes(unrelated));
  assert.ok(result.includes("# Operator note"));
  assert.equal(
    Object.keys(values).filter((name) => /_DATABASE_(?:URL|CA_PEM)$/.test(name))
      .length,
    2,
  );
  assert.equal(
    migrateSupabaseEnvironment(result, template, capabilities),
    result,
  );
});

test("keeps missing workflows blank and preserves CRLF endings", () => {
  const text = (
    legacy("STAFF") +
    "STAFF_AUTH_SCHEMA_REVIEWED=false\nOTHER_SECRET=synthetic\n"
  ).replaceAll("\n", "\r\n");
  const result = migrateSupabaseEnvironment(text, template, capabilities);
  assert.equal(parseEnv(result).CUSTOMER_DATABASE_PASSWORD, "");
  assert.equal(parseEnv(result).STAFF_AUTH_SCHEMA_REVIEWED, "false");
  assert.equal(/(?<!\r)\n/.test(result), false);
});

test("fills known public widget defaults while preserving secrets, reviews and different existing widgets", () => {
  const publicTemplate =
    "STAFF_TURNSTILE_SITE_KEY=synthetic-public-widget-00000\nNEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY=synthetic-public-widget-00000\nACCOUNT_TURNSTILE_SECRET=\nACCOUNT_TURNSTILE_REVIEWED=false\n";
  for (const existing of [
    "",
    "STAFF_TURNSTILE_SITE_KEY=\n",
    "STAFF_TURNSTILE_SITE_KEY=synthetic-other-widget-00000\n",
  ]) {
    const local =
      existing +
      "ACCOUNT_TURNSTILE_SECRET='synthetic-private-value' # keep raw\nACCOUNT_TURNSTILE_REVIEWED=true\n";
    const result = migrateSupabaseEnvironment(local, publicTemplate, [], {
      publicSite: true,
    });
    const values = parseEnv(result);
    assert.equal(
      values.STAFF_TURNSTILE_SITE_KEY,
      existing.includes("synthetic-other")
        ? "synthetic-other-widget-00000"
        : "synthetic-public-widget-00000",
    );
    assert.equal(
      values.NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY,
      "synthetic-public-widget-00000",
    );
    assert.equal(values.ACCOUNT_TURNSTILE_SECRET, "synthetic-private-value");
    assert.equal(values.ACCOUNT_TURNSTILE_REVIEWED, "true");
    assert.ok(
      result.includes(
        "ACCOUNT_TURNSTILE_SECRET='synthetic-private-value' # keep raw",
      ),
    );
    assert.equal(
      migrateSupabaseEnvironment(result, publicTemplate, [], {
        publicSite: true,
      }),
      result,
    );
  }
});

test("moves reviews only when versioned decisions match and retains raw credentials and line endings", () => {
  const example = "# Credentials\r\nPRIVATE_TOKEN=\r\n";
  const credential = "PRIVATE_TOKEN='synthetic # private' # retained";
  const local = `${credential}\r\nON_REVIEWED=true\r\nOFF_REVIEWED=false\r\nBLANK_REVIEWED=\r\n`;
  const options = {
    publicSite: true,
    reviews: { ON_REVIEWED: true, OFF_REVIEWED: false, BLANK_REVIEWED: false },
  };
  const result = migrateSupabaseEnvironment(local, example, [], options);
  assert.deepEqual(parseEnv(result), { PRIVATE_TOKEN: "synthetic # private" });
  assert.ok(result.includes(credential));
  assert.equal(/(?<!\r)\n/.test(result), false);
  assert.equal(
    migrateSupabaseEnvironment(result, example, [], options),
    result,
  );
});

test("refuses to remove unknown, changed or malformed review decisions without exposing values", () => {
  const local = "AUTH_REVIEWED=true\nPRIVATE_TOKEN=synthetic-hidden-value\n";
  for (const reviews of [
    {},
    { AUTH_REVIEWED: false },
    { AUTH_REVIEWED: "true" },
  ]) {
    assert.throws(
      () =>
        migrateSupabaseEnvironment(local, "PRIVATE_TOKEN=\n", [], {
          publicSite: true,
          reviews,
        }),
      {
        message:
          "Review decision must be preserved in runtime-reviews.json before moving AUTH_REVIEWED.",
      },
    );
  }
  assert.throws(() =>
    migrateSupabaseEnvironment("AUTH_REVIEWED=yes\n", "PRIVATE_TOKEN=\n", [], {
      publicSite: true,
      reviews: { AUTH_REVIEWED: false },
    }),
  );
});

test("generated raw passwords survive the installed Next dotenv expansion with reserved characters", () => {
  const require = createRequire(resolve(workspace, "stratum/package.json"));
  const nextRequire = createRequire(require.resolve("next/package.json"));
  const { processEnv, resetEnv } = nextRequire("@next/env");
  for (const password of [
    "synthetic:@/%?# $\\password",
    "synthetic'quote\nline",
    'synthetic"quote\\n',
    "synthetic`quote${OTHER_SECRET}",
  ]) {
    const result = migrateSupabaseEnvironment(
      legacy("STAFF", password),
      template,
      capabilities,
    );
    resetEnv();
    const [, parsed] = processEnv(
      [{ path: "synthetic", contents: result }],
      workspace,
      {
        info() {},
        error() {
          throw new Error("Synthetic dotenv parse failed");
        },
      },
      true,
    );
    assert.equal(parsed.STAFF_DATABASE_PASSWORD, password);
    resetEnv();
  }
});

test("refuses conflicting endpoints, certificates, logins, duplicate fields and unknown fields", () => {
  for (const text of [
    legacy("STAFF") +
      legacy(
        "CUSTOMER",
        "synthetic",
        "postgresql://other.example.invalid/other",
      ),
    legacy("STAFF") + "CUSTOMER_DATABASE_CA_PEM=another-synthetic-ca\n",
    legacy("STAFF") +
      "STAFF_DATABASE_PASSWORD=conflicting-synthetic-password\n",
    legacy("STAFF") + "STAFF_DATABASE_URL=another-synthetic-value\n",
    legacy("STAFF") + "UNDECLARED_DATABASE_URL=synthetic\n",
    "SUPABASE_DATABASE_URL=postgresql://synthetic:synthetic@database.example.invalid/database\n",
  ])
    assert.throws(() =>
      migrateSupabaseEnvironment(text, template, capabilities),
    );
});

test("public migration preserves settings and notes while excluding SQL authority", () => {
  const publicTemplate =
    "# Same Supabase project over HTTPS\nNEXT_PUBLIC_SUPABASE_URL=\nPUBLIC_SECRET=\n";
  const text =
    "NEXT_PUBLIC_SUPABASE_URL=https://project.example.invalid\nPUBLIC_SECRET=synthetic\n# Public operator note\n";
  const result = migrateSupabaseEnvironment(
    text,
    publicTemplate,
    capabilities,
    { publicSite: true },
  );
  assert.deepEqual(parseEnv(result), parseEnv(text));
  assert.ok(result.includes("# Public operator note"));
  assert.throws(() =>
    migrateSupabaseEnvironment(
      text + legacy("STAFF"),
      publicTemplate,
      capabilities,
      { publicSite: true },
    ),
  );
});

test("the admin example has only the shared SQL endpoint and CA and remains credential-free", async () => {
  const values = parseEnv(
    await readFile(resolve(workspace, "stratum/.env.example"), "utf8"),
  );
  assert.deepEqual(
    Object.keys(values)
      .filter((name) => /_DATABASE_(?:URL|CA_PEM)$/.test(name))
      .sort(),
    ["SUPABASE_DATABASE_CA_PEM", "SUPABASE_DATABASE_URL"],
  );
  const endpoint = new URL(values.SUPABASE_DATABASE_URL);
  assert.equal(endpoint.protocol, "postgresql:");
  assert.equal(Boolean(endpoint.hostname), true);
  assert.equal(endpoint.username, "");
  assert.equal(endpoint.password, "");
  assert.equal(endpoint.search, "");
  assert.equal(endpoint.hash, "");
  assert.equal(new X509Certificate(values.SUPABASE_DATABASE_CA_PEM).ca, true);
  assert.equal(
    Object.entries(values).filter(
      ([name, value]) => name.endsWith("_DATABASE_PASSWORD") && value,
    ).length,
    0,
  );
  assert.equal(
    Object.keys(values).filter((name) =>
      /_DATABASE_(?:USER|PASSWORD)$/.test(name),
    ).length,
    74,
  );
  for (const name of [
    "BILLING_BREVO_API_KEY",
    "INQUIRY_BREVO_API_KEY",
    "INVITATION_BREVO_API_KEY",
  ]) {
    assert.equal(Object.hasOwn(values, name), true);
    assert.equal(values[name], "");
  }
});

test("authentication diagnostics resolve the shared helper and report the new field names", () => {
  const result = spawnSync(
    process.execPath,
    ["docs/tools/check-auth-readiness.mjs", "admin"],
    { cwd: workspace, encoding: "utf8", windowsHide: true, timeout: 15000 },
  );
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.ok(report.missingSettings.includes("SUPABASE_DATABASE_URL"));
  assert.ok(report.missingSettings.includes("SUPABASE_DATABASE_CA_PEM"));
  assert.ok(report.missingSettings.includes("STAFF_DATABASE_PASSWORD"));
  assert.ok(!report.missingSettings.includes("STAFF_DATABASE_URL"));
  assert.ok(!report.missingSettings.includes("STAFF_DATABASE_CA_PEM"));
});
