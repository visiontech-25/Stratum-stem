-- Isolated Paystack checkout/webhook capabilities after0041/grants0065, before0042. NOT RUN, 2026-11-11.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_paystack_checkout NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_paystack_webhook NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_paystack_checkout,stratum_paystack_webhook;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_paystack_checkout,stratum_paystack_webhook;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_paystack_checkout,stratum_paystack_webhook;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_paystack_checkout,stratum_paystack_webhook;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
