-- Exact plans/pricing grants only. Authored 2026-11-10, NOT RUN.
-- After permissions0012 and migration0010; no login/password/provider setup.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_plans;
GRANT EXECUTE ON FUNCTION app_private.plan_list(text,uuid,uuid),app_private.plan_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_plans;
GRANT EXECUTE ON FUNCTION public.read_published_plans() TO anon,authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
