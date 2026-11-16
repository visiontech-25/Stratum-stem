-- Separate customer-rights triage capability; no fulfillment/provider authority. NOT RUN, 2026-11-10.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_rights NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_rights;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_rights;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_rights;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_rights;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
