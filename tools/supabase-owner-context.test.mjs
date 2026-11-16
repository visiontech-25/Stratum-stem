import assert from "node:assert/strict";
import test from "node:test";
import { scopeInstallPrivileges } from "./supabase-owner-context.mjs";

test("private ACL changes use the existing owner and restore the operator", () => {
  for (const surface of [
    "SCHEMA",
    "ALL TABLES IN SCHEMA",
    "ALL SEQUENCES IN SCHEMA",
    "ALL FUNCTIONS IN SCHEMA",
  ]) {
    const sql = `REVOKE ALL ON ${surface} app_private FROM stratum_customer;`;
    assert.equal(
      scopeInstallPrivileges(sql, "operator"),
      `SET LOCAL ROLE stratum_migrator;\n${sql}\nRESET ROLE;`,
    );
  }
});

test("mixed schemas retain both revocations without changing grantees", () => {
  for (const schemas of [
    "app_private, app_auth_bridge",
    "app_auth_bridge,app_private",
  ]) {
    const result = scopeInstallPrivileges(
      `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${schemas} FROM stratum_inquiry_intake,stratum_inquiry_staff;`,
      "operator",
    );
    assert.equal(result.match(/SET LOCAL ROLE stratum_migrator;/g)?.length, 1);
    assert.equal(result.match(/RESET ROLE;/g)?.length, 1);
    assert.ok(
      result.includes(
        "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_auth_bridge FROM stratum_inquiry_intake,stratum_inquiry_staff;",
      ),
    );
    assert.ok(
      result.includes(
        "SET LOCAL ROLE stratum_migrator;\nREVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM stratum_inquiry_intake,stratum_inquiry_staff;\nRESET ROLE;",
      ),
    );
  }
});

test("already owner-scoped SQL and operator-owned bridge SQL are unchanged", () => {
  for (const [sql, role] of [
    ["REVOKE ALL ON SCHEMA app_private FROM PUBLIC;", "stratum_migrator"],
    ["REVOKE ALL ON SCHEMA app_auth_bridge FROM stratum_customer;", "operator"],
    ["SELECT app_auth_bridge.require_install_context(false);", "operator"],
  ])
    assert.equal(scopeInstallPrivileges(sql, role), sql);
});

test("source comments do not interfere with role selection", () => {
  assert.equal(
    scopeInstallPrivileges(
      "\n-- Fixed role isolation.\nREVOKE ALL ON SCHEMA app_private FROM stratum_customer;",
      "operator",
    ),
    "SET LOCAL ROLE stratum_migrator;\nREVOKE ALL ON SCHEMA app_private FROM stratum_customer;\nRESET ROLE;",
  );
});

test("unsupported scope or role stops preparation", () => {
  for (const sql of [
    "REVOKE ALL ON SCHEMA app_private, auth FROM stratum_customer;",
    "REVOKE ALL ON SCHEMA app_private FROM PUBLIC;",
    "REVOKE ALL ON SCHEMA app_private, app_private FROM stratum_customer;",
  ])
    assert.throws(() => scopeInstallPrivileges(sql, "operator"));
  assert.throws(() => scopeInstallPrivileges("SELECT 1;", "postgres"));
});

test("operator grants retain exact signatures and recipients under the private owner", () => {
  for (const sql of [
    "GRANT USAGE ON SCHEMA app_private TO stratum_audit;",
    "GRANT EXECUTE ON FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) TO stratum_audit;",
    "GRANT EXECUTE ON FUNCTION app_private.iot_live_claim(text),\n app_private.iot_live_record(text,uuid,integer,jsonb) TO stratum_iot_reader;",
  ]) {
    assert.equal(
      scopeInstallPrivileges(sql, "operator"),
      `SET LOCAL ROLE stratum_migrator;\n${sql}\nRESET ROLE;`,
    );
    assert.equal(scopeInstallPrivileges(sql, "stratum_migrator"), sql);
  }
  for (const sql of [
    "GRANT EXECUTE ON FUNCTION app_private.audit_read(text),auth.audit_read(text) TO stratum_audit;",
    "GRANT EXECUTE ON FUNCTION app_private.audit_read(text) TO PUBLIC;",
    "GRANT SELECT ON TABLE app_private.audit_events TO stratum_audit;",
  ])
    assert.throws(() => scopeInstallPrivileges(sql, "operator"));
});
