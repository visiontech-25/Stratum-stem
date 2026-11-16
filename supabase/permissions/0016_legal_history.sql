-- Public published-history grants only. Authored 2026-11-10, NOT RUN.
-- After migration0012; separate history/retention/public-projection review before future application.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT EXECUTE ON FUNCTION public.read_legal_history(text,uuid),public.read_legal_version(text,uuid) TO anon,authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
