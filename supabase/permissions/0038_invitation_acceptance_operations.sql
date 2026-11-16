-- Exactly intended own invitation read/accept; no metadata, generic binder or table grants. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_invitation_acceptance;
GRANT EXECUTE ON FUNCTION app_private.invitation_acceptance_read(uuid,uuid,uuid,text),app_private.invitation_acceptance_change(uuid,uuid,jsonb,uuid,uuid) TO stratum_invitation_acceptance;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
