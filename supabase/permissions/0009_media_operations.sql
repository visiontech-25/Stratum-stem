-- Exact media runtime/projection grants. LOCAL SOURCE ONLY, 2026-11-10: NOT RUN.
-- After permissions/0008_media_role.sql and migrations/0008_media_publication.sql.
-- This is a separate reviewed extension, not authorization to apply or enable it.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_media;
GRANT EXECUTE ON FUNCTION app_private.media_list(text,uuid,uuid,text,text),
  app_private.media_change(text,uuid,uuid,text,text,uuid,integer,jsonb,uuid,uuid) TO stratum_media;
GRANT EXECUTE ON FUNCTION public.read_published_media(text) TO anon, authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
