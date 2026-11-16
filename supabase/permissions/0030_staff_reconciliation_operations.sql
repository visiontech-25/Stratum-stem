-- Own current session only, no membership/factor/handle grants. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_staff_reconciliation;
GRANT EXECUTE ON FUNCTION app_private.staff_reconciliation_read(uuid,uuid),app_private.staff_reconciliation_revoke(uuid,uuid) TO stratum_staff_reconciliation;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
