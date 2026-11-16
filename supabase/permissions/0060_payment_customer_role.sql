-- Customer-only obligation capability after0038/grants0059, before0039. NOT RUN, 2026-11-11.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_payment_customer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_payment_customer;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_payment_customer;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_payment_customer;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_payment_customer;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
