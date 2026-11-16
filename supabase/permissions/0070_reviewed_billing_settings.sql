-- Restore only the existing one customer and two billing signatures after0046. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT EXECUTE ON FUNCTION app_private.billing_read(text,uuid,uuid,jsonb),
  app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) TO stratum_billing;
GRANT EXECUTE ON FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb) TO stratum_payment_customer;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
