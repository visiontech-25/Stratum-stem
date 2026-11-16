-- Evidence-only billing callback capability, after0070 and before0047. NOT RUN, 2026-11-12.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_billing_evidence NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_billing_evidence;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_billing_evidence;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_billing_evidence;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_billing_evidence;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
