-- After0048: no new role or callable helper. Restore the sole existing owned payment signature. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT EXECUTE ON FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb) TO stratum_payment_customer;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
