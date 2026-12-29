import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import {
  containsSecret,
  containsPrivateRuntimeText,
  SAFE_EXAMPLE_DEFAULTS,
  validateBlankExample,
  validateLocalImports,
  validateManifest,
} from "./check-source.mjs";

const root = resolve("local-app");
const manifest = {
  private: true,
  packageManager: "pnpm@12.16.1",
  dependencies: { next: "16.4.5" },
  scripts: { build: "next build" },
};

describe("independent source boundary", () => {
  it("requires exact consumer-local dependencies", () => {
    expect(() => validateManifest(manifest)).not.toThrow();
    for (const version of ["workspace:*", "file:../other", "^16.4.5", "latest"])
      expect(() => validateManifest({ ...manifest, dependencies: { next: version } })).toThrow(
        "exact registry",
      );
  });
  it("rejects sibling-dependent scripts", () => {
    expect(() =>
      validateManifest({ ...manifest, scripts: { build: "node ../supabase/build.mjs" } }),
    ).toThrow("sibling checkout");
  });
  it("accepts local CSS/token and component imports but rejects escapes", () => {
    const file = resolve(root, "src/app/page.tsx");
    expect(() =>
      validateLocalImports('import { Brand } from "../components/brand";', file, root),
    ).not.toThrow();
    const css = resolve(root, "src/app/globals.css");
    expect(() =>
      validateLocalImports('@import "../../contracts/v0.1.0/tokens.css";', css, root),
    ).not.toThrow();
    expect(() =>
      validateLocalImports('@import url("../../../other/private.css");', css, root),
    ).toThrow("escapes");
    expect(() =>
      validateLocalImports('export { value } from "../../../other/private";', file, root),
    ).toThrow("escapes");
    expect(() =>
      validateLocalImports('const value = require("../../../other/private");', file, root),
    ).toThrow("escapes");
    expect(() =>
      validateLocalImports(
        'const sample = \'import "../../../other/private";\'; // import "../../../other/private";',
        file,
        root,
      ),
    ).not.toThrow();
    expect(() => validateLocalImports('import "../../../other/private";', file, root)).toThrow(
      "escapes",
    );
    expect(() =>
      validateLocalImports('const x = import("../../../other/private");', file, root),
    ).toThrow("escapes");
  });
});

describe("sanitized configuration and secret scans", () => {
  it("accepts a public widget key by format without allowing a secret-key default", () => {
    const key = "0x" + "a".repeat(20);
    expect(() => validateBlankExample(`STAFF_TURNSTILE_SITE_KEY=${key}`)).not.toThrow();
    expect(() => validateBlankExample(`STAFF_TURNSTILE_SECRET=${key}`)).toThrow();
    expect(() => validateBlankExample("STAFF_TURNSTILE_SITE_KEY=not-a-widget-key")).toThrow();
  });
  it("accepts blank unique example values and rejects duplicates or unknown defaults", () => {
    expect(() =>
      validateBlankExample("# Operator fills a separate local file\nAPP_ORIGIN=\nSUPABASE_URL=\n"),
    ).not.toThrow();
    for (const text of ["APP_ORIGIN=https://example.invalid", "APP_ORIGIN=\nAPP_ORIGIN=", ""])
      expect(() => validateBlankExample(text)).toThrow();
  });
  it("accepts verified nonsecret defaults and explicit unreviewed switches", () => {
    const defaults = Object.entries(SAFE_EXAMPLE_DEFAULTS)
      .map(([name, value]) => `${name}=${value}`)
      .join("\n");
    expect(() =>
      validateBlankExample(
        `${defaults}\nSTAFF_AUTH_SCHEMA_REVIEWED=false\nSUPABASE_PUBLISHABLE_KEY=`,
      ),
    ).not.toThrow();
  });
  it("rejects credentials, enabled reviews and unapproved URLs even beside safe defaults", () => {
    for (const value of [
      "SUPABASE_PUBLISHABLE_KEY=example-key",
      "STAFF_RATE_LIMIT_REST_TOKEN=example-token",
      "STAFF_DATABASE_URL=postgresql://user:password@host/db",
      "STAFF_DATABASE_PASSWORD=synthetic-password",
      "SUPABASE_DATABASE_URL=postgresql://user:password@host/db",
      "SUPABASE_DATABASE_URL=postgresql://host/db?sslmode=disable",
      "SUPABASE_DATABASE_URL=https://host/db",
      "SUPABASE_DATABASE_URL=postgresql://host/db#fragment",
      "SUPABASE_DATABASE_CA_PEM=not-a-certificate",
      "STAFF_AUTH_SCHEMA_REVIEWED=true",
      "RESEND_API_KEY=",
      "INQUIRY_RESEND_API_KEY=",
      "INVITATION_RESEND_API_KEY=",
      "SUPABASE_URL=https://ualwfecuokvnwpshfudl.supabase.co?token=example",
      "SUPABASE_URL=https://user:password@ualwfecuokvnwpshfudl.supabase.co",
    ])
      expect(() => validateBlankExample(`APP_ORIGIN=http://127.0.0.1:3001\n${value}`)).toThrow();
  });
  it("accepts the example's populated shared endpoint and public CA without allowing LOGIN passwords", async () => {
    const text = await readFile(resolve(".env.example"), "utf8");
    const values = parseEnv(text);
    expect(Boolean(values.SUPABASE_DATABASE_URL)).toBe(true);
    expect(Boolean(values.SUPABASE_DATABASE_CA_PEM)).toBe(true);
    expect(() => validateBlankExample(text)).not.toThrow();
    expect(() =>
      validateBlankExample(`${text}\nUNDECLARED_DATABASE_PASSWORD=synthetic-password`),
    ).toThrow();
  });
  it("recognizes sensitive key patterns without printing them", () => {
    expect(containsSecret("sb_" + "secret_" + "a".repeat(24))).toBe(true);
    const pemLabel = "-----BEGIN " + "PRIVATE KEY-----";
    expect(containsSecret(pemLabel)).toBe(false);
    expect(containsSecret(pemLabel + "\n" + "A".repeat(48))).toBe(true);
    expect(containsSecret(pemLabel + "\\n" + "A".repeat(48))).toBe(true);
    const token = [
      Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
      Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url"),
      "signature",
    ].join(".");
    expect(containsSecret(token)).toBe(true);
    expect(containsSecret("sb_publishable_" + "a".repeat(24))).toBe(false);
    expect(containsSecret("No credentials are present.")).toBe(false);
  });
  it("allows rejection patterns while detecting actual privileged references", () => {
    const name = "DATABASE_" + "URL";
    expect(
      containsPrivateRuntimeText(`if (/${name}|SERVICE_ROLE/.test(key)) return null;`, "config.ts"),
    ).toBe(false);
    for (const text of [
      `process.env.${name}`,
      `process.env["${name}"]`,
      `const authority = "${name}";`,
      `const pattern = /${name}/; const authority = process.env.${name};`,
    ])
      expect(containsPrivateRuntimeText(text, "config.ts")).toBe(true);
    expect(containsPrivateRuntimeText(name, "bundle.json")).toBe(true);
    expect(containsPrivateRuntimeText("stratum-private-admin", "bundle.js")).toBe(true);
    const map = (source) =>
      JSON.stringify({ version: 3, sources: ["config.ts"], sourcesContent: [source] });
    expect(
      containsPrivateRuntimeText(map(`if (/${name}/.test(key)) return null;`), "bundle.js.map"),
    ).toBe(false);
    expect(containsPrivateRuntimeText(map(`process.env.${name}`), "bundle.js.map")).toBe(true);
    expect(containsPrivateRuntimeText(map("stratum-private-admin"), "bundle.js.map")).toBe(true);
    expect(
      containsPrivateRuntimeText(
        `/** Never set ${name}. */ const publicKey = "publishable";`,
        "config.ts",
      ),
    ).toBe(false);
    expect(
      containsPrivateRuntimeText(`// Reject /${name}/\nprocess.env.${name}`, "config.ts"),
    ).toBe(true);
    expect(
      containsPrivateRuntimeText(
        JSON.stringify({ sections: [{ map: JSON.parse(map(`process.env.${name}`)) }] }),
        "index.map",
      ),
    ).toBe(true);
  });
});
