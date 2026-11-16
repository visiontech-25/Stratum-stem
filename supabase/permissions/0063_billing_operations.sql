-- Exactly two staff billing entrypoints after0040. No tables/customer/helper/provider grants. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_billing;
GRANT EXECUTE ON FUNCTION app_private.billing_read(text,uuid,uuid,jsonb),app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) TO stratum_billing;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
