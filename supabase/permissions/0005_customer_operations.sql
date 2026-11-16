-- Exact customer runtime surface. Authored 2026-11-09, NOT applied or verified.
-- After permissions/0004_customer_role.sql and migrations/0001..0006.
-- No login, password, membership, legal approval or provider setup is provisioned.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
REVOKE ALL ON SCHEMA app_private FROM stratum_customer;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM stratum_customer;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_customer;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM stratum_customer;
GRANT USAGE ON SCHEMA app_private TO stratum_customer;
GRANT EXECUTE ON FUNCTION
  app_private.begin_customer_operation(uuid,uuid,text,timestamptz,text,uuid,text),
  app_private.customer_read(text),
  app_private.customer_onboard(text),
  app_private.customer_profile(text),
  app_private.customer_accept_terms(text),
  app_private.customer_consent(text),
  app_private.customer_support(text),
  app_private.customer_rights(text),
  app_private.customer_revoke_all(text)
  TO stratum_customer;
-- Exactly one transaction/backend-bound context and one fixed consumer per operation.
-- Runtime computes the digest of jsonb::text with pg_catalog functions; no digest helper grant.
-- Staff's seven-function surface is unchanged. Auth bridge/internal helpers stay ungranted.
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
