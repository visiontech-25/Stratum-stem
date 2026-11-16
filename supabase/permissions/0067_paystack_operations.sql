-- Exact Paystack capability grants after0042. No tables/helper/other-domain grants. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_paystack_checkout,stratum_paystack_webhook;
GRANT EXECUTE ON FUNCTION app_private.paystack_checkout_operation(uuid,uuid,text,timestamptz,jsonb,text,jsonb),
  app_private.paystack_checkout_accept(uuid,uuid,text,timestamptz,text,uuid,text) TO stratum_paystack_checkout;
GRANT EXECUTE ON FUNCTION app_private.paystack_event_accept(text,text,text),app_private.paystack_event_verify(text,jsonb) TO stratum_paystack_webhook;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
