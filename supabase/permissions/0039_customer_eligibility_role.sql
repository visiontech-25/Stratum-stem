-- Identity-bound reviewed customer eligibility only; no customer account, consent or staff authority. NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_customer_eligibility NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_customer_eligibility;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_customer_eligibility;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_customer_eligibility;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_customer_eligibility;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
