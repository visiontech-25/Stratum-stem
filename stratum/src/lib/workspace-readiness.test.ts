import { expect, it } from "vitest";
import { workspaceReadiness } from "./workspace-readiness";

it("distinguishes absent settings from pending reviews without exposing server values", () => {
  const checks = workspaceReadiness({
    SUPABASE_DATABASE_URL: "postgresql://db.example.invalid/app",
    SUPABASE_DATABASE_CA_PEM: "synthetic-ca",
    SETTINGS_DATABASE_USER: "synthetic-user",
    SETTINGS_DATABASE_PASSWORD: "synthetic-password",
  });
  expect(checks.find((item) => item.id === "settings")).toMatchObject({
    configured: false,
    missing: [],
  });
  expect(checks.find((item) => item.id === "policy")).toMatchObject({
    configured: false,
    missing: ["POLICY_DATABASE_USER", "POLICY_DATABASE_PASSWORD"],
  });
  expect(checks.find((item) => item.id === "iot_admin")?.missing).toEqual(
    expect.arrayContaining(["IOT_ENVELOPE_KEY", "IOT_LIVE_KEY"]),
  );
  expect(new Set(checks.map((item) => item.id)).size).toBe(checks.length);
  expect(JSON.stringify(checks)).not.toMatch(/synthetic-|db\.example\.invalid/);
});
