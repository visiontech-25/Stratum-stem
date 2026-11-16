-- Intended-identity acceptance only, separate from staff authoring and provider delivery. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_invitation_acceptance NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_invitation_acceptance;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_invitation_acceptance;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_invitation_acceptance;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_invitation_acceptance;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
