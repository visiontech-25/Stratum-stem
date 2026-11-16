-- Exact legal authoring grants only. Authored 2026-11-10, NOT RUN.
-- After permissions0014 and migration0011. No login/password/activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_legal;
GRANT EXECUTE ON FUNCTION app_private.legal_list(text,uuid,uuid),app_private.legal_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_legal;
GRANT EXECUTE ON FUNCTION public.read_published_legal() TO anon,authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
