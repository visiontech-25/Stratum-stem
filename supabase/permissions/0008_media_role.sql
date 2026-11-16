-- Additive media role, 2026-11-10. LOCAL SOURCE ONLY: NOT RUN.
-- After the original eight identity/owner/staff files; do not rerun those files.
-- No login/password, inherited membership, hosted setup or publication activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_media NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_auth_bridge FROM stratum_media;
REVOKE ALL ON ALL TABLES IN SCHEMA app_auth_bridge FROM stratum_media;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_auth_bridge FROM stratum_media;
REVOKE ALL ON SCHEMA app_private FROM stratum_media;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM stratum_media;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_media;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM stratum_media;
DO $boundary$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = 'stratum_media'::regrole::oid)
    OR pg_catalog.has_schema_privilege('stratum_media','auth','USAGE,CREATE') THEN
    RAISE EXCEPTION 'Media runtime role is not isolated';
  END IF;
END;
$boundary$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
