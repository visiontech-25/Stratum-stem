-- Exactly private invitation list/change, no token/outbox/provider/read helper grants. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_invitations;
GRANT EXECUTE ON FUNCTION app_private.invitation_list(text,uuid,uuid,uuid),app_private.invitation_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_invitations;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
