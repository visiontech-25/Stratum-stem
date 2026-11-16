-- Exactly two private rights triage entrypoints; same customer read signature restored. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_rights;
GRANT EXECUTE ON FUNCTION app_private.rights_read(text,uuid,uuid,jsonb),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_rights;
-- Same customer read signature; private review/assignment evidence never projects.
GRANT EXECUTE ON FUNCTION app_private.customer_read(text) TO stratum_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
