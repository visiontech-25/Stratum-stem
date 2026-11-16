-- Own current Auth-session reconciliation only; no factor reset/identity replacement. Authored 2026-11-10; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_staff_reconciliation NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_staff_reconciliation;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_staff_reconciliation;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_staff_reconciliation;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_staff_reconciliation;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
