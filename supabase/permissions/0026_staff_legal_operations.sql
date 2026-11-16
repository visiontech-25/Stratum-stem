-- Fixed staff legal publication entrypoints only. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_staff_legal;
GRANT EXECUTE ON FUNCTION app_private.staff_legal_list(text,uuid,uuid),app_private.staff_legal_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_staff_legal;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
