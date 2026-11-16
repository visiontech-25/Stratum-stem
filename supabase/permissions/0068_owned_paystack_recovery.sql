-- Restore only the same two checkout signatures after0044 replaces their nongranted cores. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT EXECUTE ON FUNCTION app_private.paystack_checkout_operation(uuid,uuid,text,timestamptz,jsonb,text,jsonb),
  app_private.paystack_checkout_accept(uuid,uuid,text,timestamptz,text,uuid,text) TO stratum_paystack_checkout;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
