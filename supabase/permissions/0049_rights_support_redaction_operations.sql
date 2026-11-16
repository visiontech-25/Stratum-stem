-- Restore exactly two rights signatures after0032; support/customer signatures stay unchanged. NOT RUN, 2026-11-10.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT EXECUTE ON FUNCTION app_private.rights_read(text,uuid,uuid,jsonb),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
