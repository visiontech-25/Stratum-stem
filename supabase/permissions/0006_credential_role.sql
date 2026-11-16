-- Isolated public credential role. Authored 2026-11-09, NOT applied or reviewed.
-- After customer permissions 0005; no LOGIN, password or membership is provisioned.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_credentials NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_auth_bridge, app_private FROM stratum_credentials;
REVOKE ALL ON ALL TABLES IN SCHEMA app_auth_bridge, app_private FROM stratum_credentials;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_credentials;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_auth_bridge, app_private FROM stratum_credentials;
DO $boundary$
BEGIN
  IF pg_catalog.has_schema_privilege('stratum_credentials','auth','USAGE,CREATE')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = 'stratum_credentials'::regrole::oid)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = 'stratum_credentials'::regrole::oid) THEN
    RAISE EXCEPTION 'Credential role is not isolated';
  END IF;
END;
$boundary$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
