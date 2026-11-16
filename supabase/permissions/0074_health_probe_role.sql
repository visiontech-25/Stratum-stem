-- After0062; before0063. Machine-only sanitized probe writer. SOURCE ONLY, NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_health_probe NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_health_probe;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_health_probe;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_health_probe;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_health_probe;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
