-- SYNTHETIC LOCAL TEST FIXTURE ONLY. NEVER APPLY TO SUPABASE/HOSTED DATABASES.
-- The app-owned harness must create a fresh isolated cluster, with this unique
-- operator, before reading this file. This minimal Auth shape is NOT hosted
-- compatibility, MFA provenance, provider, TLS or Supabase integration evidence.
DO $guard$
BEGIN
  IF session_user <> 'stratum_test_operator'
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'auth')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'app_private') THEN
    RAISE EXCEPTION 'Synthetic fixture requires a new isolated loopback test cluster';
  END IF;
END;
$guard$;
BEGIN;
CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE service_role NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA stratum_test_lab;
REVOKE ALL ON SCHEMA stratum_test_lab FROM PUBLIC;
CREATE TABLE stratum_test_lab.marker (synthetic_only boolean NOT NULL CHECK (synthetic_only));
INSERT INTO stratum_test_lab.marker VALUES (true);
CREATE SCHEMA auth;
CREATE TYPE auth.aal_level AS ENUM ('aal1', 'aal2');
CREATE TABLE auth.users (
  id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, banned_until timestamptz
);
CREATE TABLE auth.mfa_factors (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  factor_type text NOT NULL, status text NOT NULL
);
CREATE TABLE auth.sessions (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  aal auth.aal_level, factor_id uuid, not_after timestamptz,
  -- Nullable deliberately: negative tests must reject absent original issuance.
  -- This synthetic column proves neither hosted semantics nor refresh behavior.
  created_at timestamptz DEFAULT clock_timestamp()
);
CREATE TABLE auth.mfa_challenges (
  id uuid PRIMARY KEY, factor_id uuid NOT NULL REFERENCES auth.mfa_factors(id) ON DELETE CASCADE,
  verified_at timestamptz
);
COMMIT;
