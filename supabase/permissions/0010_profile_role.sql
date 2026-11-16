-- Separate own-profile/team role, 2026-11-10. Authored, NOT VERIFIED/NOT RUN.
-- After original eight; no original grants/policies modified. No login/password is provisioned.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_profiles NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private, app_auth_bridge FROM stratum_profiles;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private, app_auth_bridge FROM stratum_profiles;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private, app_auth_bridge FROM stratum_profiles;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_profiles;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
