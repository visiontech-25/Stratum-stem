-- Exact private FAQ operations and published-only public read. Authored 2026-11-10, NOT RUN.
-- After role0019 and migration0014. No raw table/helper or testimonial authority.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_faq;
GRANT EXECUTE ON FUNCTION app_private.faq_list(text,uuid,uuid),app_private.faq_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_faq;
GRANT EXECUTE ON FUNCTION public.read_published_faq(text) TO anon,authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
