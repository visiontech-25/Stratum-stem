import { defineConfig, devices } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

// Parser-ready synthetic values only. Routes and Cloudflare are intercepted by the tests;
// no live review flag, credential file, provider account or database is modified.
const baseURL = "http://127.0.0.1:43003";
// Blank all declared inputs so Next cannot inherit private local capability credentials.
const emptyEnvironment = Object.fromEntries(
  Object.keys(parseEnv(readFileSync(resolve(__dirname, ".env.example"), "utf8"))).map((name) => [
    name,
    "",
  ]),
);
export default defineConfig({
  testDir: "./tests/captcha",
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: { baseURL, screenshot: "only-on-failure" },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: "node tests/captcha/start-server.mjs",
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      ...emptyEnvironment,
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_ENV: "production",
      APP_ORIGIN: baseURL,
      SUPABASE_URL: "https://synthetic.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_public_only_0000",
      ADMIN_RUNTIME_MODEL: "isolated",
      STAFF_CSRF_SECRET: "s".repeat(43),
      STAFF_TURNSTILE_SITE_KEY: "synthetic-site-key-00000",
      STAFF_DATABASE_URL:
        "postgresql://synthetic_login:synthetic_only@database.example.invalid/staff",
      STAFF_DATABASE_USER: "",
      STAFF_DATABASE_PASSWORD: "",
      STAFF_DATABASE_CA_PEM: "-----BEGIN CERTIFICATE-----\nSYNTHETIC-NOT-A-CERTIFICATE",
      STAFF_RATE_LIMIT_REST_URL: "https://synthetic.upstash.io",
      STAFF_RATE_LIMIT_REST_TOKEN: "synthetic-unused-token-00000",
    },
  },
});
