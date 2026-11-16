-- After0033. Replace FAQ list signature with fixed read; still exactly two private entrypoints. NOT RUN, 2026-11-10.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT EXECUTE ON FUNCTION app_private.faq_read(text,uuid,uuid,jsonb),app_private.faq_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_faq;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
