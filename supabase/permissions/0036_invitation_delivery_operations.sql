-- Exactly claim/evidence for stored sealed invitations; no token/table/helper/browser authority. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_invitation_delivery;
GRANT EXECUTE ON FUNCTION app_private.invitation_delivery_claim(uuid,bigint,uuid),app_private.invitation_delivery_evidence(jsonb) TO stratum_invitation_delivery;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
