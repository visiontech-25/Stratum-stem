-- First-factor fixed read/change, no Auth table access or reset capability. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_staff_enrollment;
GRANT EXECUTE ON FUNCTION app_private.staff_enrollment_read(uuid,uuid),app_private.staff_enrollment_change(uuid,uuid,jsonb) TO stratum_staff_enrollment;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
