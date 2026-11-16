-- Exact separate profile/team runtime grants. Authored 2026-11-10, NOT RUN.
-- After media branch, profile role 0010 and migration 0009. No login/password provisioning.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_profiles;
GRANT EXECUTE ON FUNCTION app_private.profile_read_own(text,uuid,uuid),
  app_private.profile_read_team(text,uuid,uuid),app_private.profile_change(text,uuid,uuid,jsonb,uuid,uuid)
  TO stratum_profiles;
GRANT EXECUTE ON FUNCTION public.read_published_team() TO anon,authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
