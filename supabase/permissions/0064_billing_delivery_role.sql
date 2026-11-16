-- One-shot fixed billing receipt delivery after0040/grants0063, before0041. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_billing_delivery NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_billing_delivery;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_billing_delivery;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_billing_delivery;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_billing_delivery;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
