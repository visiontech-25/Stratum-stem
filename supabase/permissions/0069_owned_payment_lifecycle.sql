-- Restore the sole owned payment signature after0045 replaces its nongranted core. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT EXECUTE ON FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb) TO stratum_payment_customer;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
