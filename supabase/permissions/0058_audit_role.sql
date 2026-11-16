-- Read-only redacted audit capability after0037/grants0057, before0038. NOT RUN, 2026-11-11.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_audit NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_audit;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_audit;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_audit;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_audit;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
