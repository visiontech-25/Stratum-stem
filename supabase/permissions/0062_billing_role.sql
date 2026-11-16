-- Fixed staff Till reconciliation after0039/grants0061, before0040. NOT RUN, 2026-11-11.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_billing NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_billing;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_billing;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_billing;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_billing;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
