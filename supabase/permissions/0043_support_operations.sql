-- Exactly two staff support operations; no direct private/Auth table or helper access. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_support;
GRANT EXECUTE ON FUNCTION app_private.support_read(text,uuid,uuid,jsonb),app_private.support_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_support;
-- Same customer signatures and nine-entrypoint inventory; renamed legacy cores remain nongranted.
GRANT EXECUTE ON FUNCTION app_private.customer_read(text),app_private.customer_support(text) TO stratum_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
