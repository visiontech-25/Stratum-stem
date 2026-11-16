-- Evidence-only fixed callback entrypoint after0071/0047. NOT RUN, 2026-11-12.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_billing_evidence;
GRANT EXECUTE ON FUNCTION app_private.billing_notice_evidence(jsonb) TO stratum_billing_evidence;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
