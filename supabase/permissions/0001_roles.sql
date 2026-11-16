-- Role foundation for operator review; not executed or independently reviewed.
-- Apply before migrations. No passwords or LOGIN are created.
-- Runtime LOGIN provisioning requires separate TLS/isolation authorization; never grant these
-- roles to anon/authenticated/service_role or a shared application credential.
BEGIN;
DO $operator$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000
    OR current_user <> session_user
    OR (session_user <> 'postgres' AND NOT (
      session_user = 'stratum_test_operator'
      AND pg_catalog.inet_server_addr() = '127.0.0.1'::inet
      AND pg_catalog.to_regclass('stratum_test_lab.marker') IS NOT NULL
    )) THEN
    RAISE EXCEPTION 'Role foundation requires the reviewed PostgreSQL 16+ operator';
  END IF;
END;
$operator$;

CREATE ROLE stratum_migrator NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_admin NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_ingest NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_payment NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_outbox NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_demo NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_bootstrap NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- Fixed to prevent the 0LP01 admin grantor loop error on Supabase PG17
GRANT stratum_migrator TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;

-- Auth rights are not redelegated. 0003_auth_bridge.sql checks the operator's
-- effective rights and provides four narrow reads; native FKs remain on auth.users.
DO $schema$
BEGIN
  -- CREATE SCHEMA AUTHORIZATION requires owner-role authority. This temporary
  -- inheritance is transactional, and is restored before this file commits.
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I', session_user, session_user);
END;
$schema$;

CREATE SCHEMA app_private AUTHORIZATION stratum_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO stratum_migrator;
SET LOCAL ROLE stratum_migrator;
REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE stratum_migrator IN SCHEMA app_private
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE stratum_migrator IN SCHEMA app_private
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE stratum_migrator IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;
RESET ROLE;
GRANT stratum_migrator TO CURRENT_USER WITH INHERIT FALSE;
COMMIT;