-- Credential-only extension candidate. Authored 2026-11-10, NOT applied or reviewed.
-- After customer grants 0005, credential role 0006 and migration 0007.
-- No runtime login/password/membership or provider configuration is provisioned.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
REVOKE ALL ON SCHEMA app_private FROM stratum_credentials;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM stratum_credentials;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_credentials;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM stratum_credentials;
GRANT USAGE ON SCHEMA app_private TO stratum_credentials;
GRANT EXECUTE ON FUNCTION
  app_private.claim_public_credential(uuid,uuid,text,timestamptz,text),
  app_private.record_public_credential(uuid,uuid,timestamptz,text)
  TO stratum_credentials;
-- Exactly two entrypoints. Customer's nine and staff's seven are unchanged.
-- Internal history/runtime helpers and all Auth bridge functions remain ungranted.
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
