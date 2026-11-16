-- Exactly directory/change; no generic binder/table/Auth/history grants. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_members;
GRANT EXECUTE ON FUNCTION app_private.member_directory(text,uuid,uuid,uuid),app_private.member_access_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_members;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
