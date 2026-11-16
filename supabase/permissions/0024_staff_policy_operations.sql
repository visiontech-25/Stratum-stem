-- Only current own staff documents and explicit acceptance. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_staff_policy;
GRANT EXECUTE ON FUNCTION app_private.staff_policy_read(uuid,uuid),app_private.staff_policy_accept(uuid,uuid,jsonb,uuid,uuid) TO stratum_staff_policy;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
