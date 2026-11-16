-- Exact customer-only payment operation after0039. No table/helper/customer-context grant. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_payment_customer;
GRANT EXECUTE ON FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb) TO stratum_payment_customer;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
