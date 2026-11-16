-- Intended-identity invitation authoring/lifecycle only. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_invitations NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_invitations;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_invitations;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_invitations;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_invitations;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
