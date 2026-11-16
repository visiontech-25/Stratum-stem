-- After0034. Exactly two private media entrypoints; prior cores remain nongranted. NOT RUN, 2026-11-10.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT EXECUTE ON FUNCTION app_private.media_read(text,uuid,uuid,jsonb),
  app_private.media_change(text,uuid,uuid,text,text,uuid,integer,jsonb,uuid,uuid) TO stratum_media;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
