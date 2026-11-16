-- Exact one-shot billing notice claim/accept functions only, after0041. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_billing_delivery;
GRANT EXECUTE ON FUNCTION app_private.billing_notice_claim(text,uuid),app_private.billing_notice_accept(text,uuid,uuid) TO stratum_billing_delivery;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
