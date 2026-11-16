-- Dedicated plans/pricing runtime role. Authored 2026-11-10, NOT RUN.
-- After original eight and media/profile branches. No login/password or hosted setup.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_plans NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_plans;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_plans;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_plans;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_plans;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
