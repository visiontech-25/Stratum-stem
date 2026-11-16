-- Exactly two private content entrypoints and one published-only public projection. NOT RUN, 2026-11-11.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_content;
GRANT EXECUTE ON FUNCTION app_private.content_read(text,uuid,uuid,jsonb),app_private.content_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_content;
GRANT EXECUTE ON FUNCTION public.read_published_content(text) TO anon,authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
