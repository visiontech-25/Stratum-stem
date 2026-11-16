-- Additive customer role; operator authoring only, NOT applied or verified.
-- Apply after 0001_roles, 0003_auth_bridge and migrations 0001..0004.
-- No LOGIN, password, role membership or provider configuration is provisioned.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_customer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_auth_bridge FROM stratum_customer;
REVOKE ALL ON ALL TABLES IN SCHEMA app_auth_bridge FROM stratum_customer;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_auth_bridge FROM stratum_customer;
REVOKE ALL ON SCHEMA app_private FROM stratum_customer;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM stratum_customer;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_customer;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM stratum_customer;
DO $boundary$
BEGIN
  IF pg_catalog.has_schema_privilege('stratum_customer','auth','USAGE,CREATE')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = 'stratum_customer'::regrole::oid)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner = 'stratum_customer'::regrole::oid) THEN
    RAISE EXCEPTION 'Customer role foundation is not isolated';
  END IF;
END;
$boundary$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
