-- Exactly cofounder identity-bound eligibility read/change; no direct table/Auth/helper authority. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_customer_eligibility;
GRANT EXECUTE ON FUNCTION app_private.customer_eligibility_read(text,uuid,uuid,uuid),app_private.customer_eligibility_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_customer_eligibility;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
