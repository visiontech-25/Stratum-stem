-- SYNTHETIC STAFF TEST SUPPORT ONLY. NEVER APPLY TO SUPABASE/HOSTED DATABASES.
-- Separate branch after 0000_auth_fixture.sql, permissions/0001_roles.sql,
-- migrations/0001_identity_storage.sql through 0004_staff_session_operations.sql,
-- bootstrap/0001_establish_owner.sql and tests/0001_owner_seed.sql.
-- Do not append this seed to the owner-only assertion/transaction campaign: that
-- campaign needs an open bootstrap. It remains compatible without migrations 0003/0004.
-- All identities, handles, challenges, assent and review references are fictitious.
-- This fixture proves no hosted schema, original-issuance, signed MFA, TLS or
-- process-isolation gate. It creates no LOGIN and changes no hosted configuration.
DO $guard$
BEGIN
  IF session_user <> 'stratum_test_operator'
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only)
    OR pg_catalog.to_regclass('stratum_test_lab.staff_marker') IS NOT NULL
    OR pg_catalog.to_regclass('app_private.staff_operation_receipts') IS NULL
    OR pg_catalog.to_regprocedure('app_private.staff_revoke_all_sessions()') IS NULL
    OR EXISTS (SELECT 1 FROM app_private.permanent_owner)
    OR NOT EXISTS (SELECT 1 FROM app_private.bootstrap_state WHERE singleton AND NOT closed) THEN
    RAISE EXCEPTION 'Staff seeds require the fresh owned synthetic fixture and open bootstrap';
  END IF;
END;
$guard$;
BEGIN;
CREATE TABLE stratum_test_lab.staff_marker (
  synthetic_only boolean PRIMARY KEY CHECK (synthetic_only)
);
INSERT INTO stratum_test_lab.staff_marker VALUES (true);
CREATE TABLE stratum_test_lab.staff_fixture_sessions (
  fixture_name text PRIMARY KEY,
  session_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_sessions(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  auth_session_id uuid NOT NULL,
  handle_digest text NOT NULL UNIQUE REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT
);

-- Exercise the real installer with only the guarded fictitious fixture. A real
-- ceremony still requires separately authorized, independently verified evidence.
SELECT app_private.operator_establish_owner(
  '00000000-0000-4000-8000-000000000001'::uuid,
  '20000000-0000-4000-8000-000000000001'::uuid,
  'Synthetic staff campaign owner', 'SYNTHETIC-STAFF-ONLY');
INSERT INTO app_private.profiles
  (id, public_profile_id, email, full_name, membership_kind, role, is_active)
VALUES ('00000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002',
  'owner-b@stratum.test.invalid', 'Synthetic ordinary cofounder', 'cofounder', 'editor', true);
UPDATE app_private.profiles SET is_active = true, role = 'viewer'
  WHERE id = '00000000-0000-4000-8000-000000000003'::uuid;
-- Explicit original times here are synthetic data, not a model of token refresh.
UPDATE auth.sessions SET created_at = pg_catalog.clock_timestamp() - interval '5 minutes';
INSERT INTO auth.sessions (id, user_id, aal, factor_id, not_after, created_at) VALUES
  ('20000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 'aal2',
    '10000000-0000-4000-8000-000000000001', pg_catalog.clock_timestamp() + interval '1 hour',
    pg_catalog.clock_timestamp() - interval '4 minutes'),
  ('20000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000001', 'aal2',
    '10000000-0000-4000-8000-000000000001', pg_catalog.clock_timestamp() + interval '1 hour',
    pg_catalog.clock_timestamp() - interval '3 minutes');
-- The second Auth session is admitted; the third deliberately has no private
-- handle, so identity-wide denial tests must cover it without a private row.
DO $admit$
DECLARE
  fixture record;
  admitted_id uuid;
BEGIN
  FOR fixture IN SELECT * FROM (VALUES
    ('owner-current', '00000000-0000-4000-8000-000000000001'::uuid,
      '20000000-0000-4000-8000-000000000001'::uuid, repeat('b', 64)),
    ('owner-other', '00000000-0000-4000-8000-000000000001'::uuid,
      '20000000-0000-4000-8000-000000000101'::uuid, repeat('c', 64)),
    ('cofounder-current', '00000000-0000-4000-8000-000000000002'::uuid,
      '20000000-0000-4000-8000-000000000002'::uuid, repeat('d', 64)),
    ('staff-current', '00000000-0000-4000-8000-000000000003'::uuid,
      '20000000-0000-4000-8000-000000000003'::uuid, repeat('e', 64))
  ) AS fixtures(fixture_name, user_id, auth_session_id, handle_digest) LOOP
    SELECT a.session_id INTO admitted_id FROM app_private.admit_staff_session(
      fixture.handle_digest, fixture.user_id, fixture.auth_session_id) AS a;
    INSERT INTO stratum_test_lab.staff_fixture_sessions
      (fixture_name, session_id, user_id, auth_session_id, handle_digest)
      VALUES (fixture.fixture_name, admitted_id, fixture.user_id, fixture.auth_session_id, fixture.handle_digest);
  END LOOP;
END;
$admit$;

CREATE FUNCTION stratum_test_lab.staff_guard()
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
BEGIN
  IF session_user <> 'stratum_test_operator'
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only)
    OR NOT EXISTS (SELECT 1 FROM stratum_test_lab.staff_marker WHERE synthetic_only) THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Owned synthetic staff fixture is required';
  END IF;
END;
$function$;
CREATE FUNCTION stratum_test_lab.staff_snapshot()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $function$
  -- Keep the owner-only function and its migration prerequisites unchanged. Staff
  -- expectations and the separate outer-transaction campaign use THIS extension.
  SELECT stratum_test_lab.snapshot() || pg_catalog.jsonb_build_object(
    'staff_policies', (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) ORDER BY p.operation)
      FROM app_private.staff_operation_policies AS p),
    'staff_mfa', (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(v) ORDER BY v.challenge_id)
      FROM app_private.staff_mfa_verifications AS v),
    'staff_auth_denials', (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.user_id, r.auth_session_id)
      FROM app_private.staff_auth_session_revocations AS r),
    'staff_identity_denials', (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.user_id)
      FROM app_private.staff_identity_revocations AS r),
    'staff_receipts', (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) ORDER BY r.transaction_id, r.backend_pid)
      FROM app_private.staff_operation_receipts AS r),
    'staff_fixture_sessions', (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s) ORDER BY s.fixture_name)
      FROM stratum_test_lab.staff_fixture_sessions AS s),
    'staff_test_audit_constraints', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'name', c.conname, 'definition', pg_catalog.pg_get_constraintdef(c.oid)) ORDER BY c.conname)
      FROM pg_catalog.pg_constraint AS c
      WHERE c.conrelid = 'app_private.audit_events'::regclass
        AND c.conname LIKE 'synthetic_staff_%')
  );
$function$;
CREATE FUNCTION stratum_test_lab.staff_expect_sqlstate(p_label text, p_sql text, p_expected text DEFAULT '42501')
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  before_state jsonb;
  before_role name := current_user;
  actual_state text;
  unexpectedly_succeeded boolean := false;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  IF p_label IS NULL OR p_label !~ '^[a-z0-9][a-z0-9-]{0,79}$'
    OR p_sql IS NULL OR p_expected IS NULL OR p_expected !~ '^[0-9A-Z]{5}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Invalid synthetic staff expectation';
  END IF;
  before_state := stratum_test_lab.staff_snapshot();
  -- Dynamic SQL is guarded, security-invoker LAB infrastructure only. It is never
  -- a runtime dispatcher and is never granted to an application or capability role.
  BEGIN
    EXECUTE p_sql;
    unexpectedly_succeeded := true;
    RAISE EXCEPTION USING ERRCODE = 'ST001', MESSAGE = 'Rollback unexpected synthetic success';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS actual_state = RETURNED_SQLSTATE;
  END;
  IF unexpectedly_succeeded OR actual_state IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002',
      MESSAGE = pg_catalog.format('Synthetic staff check %s expected %s, received %s', p_label, p_expected, actual_state);
  END IF;
  PERFORM stratum_test_lab.assert_true(current_user = before_role, p_label || ': role restored');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot() = before_state,
    p_label || ': complete staff state unchanged');
END;
$function$;
CREATE FUNCTION stratum_test_lab.staff_denied(
  p_label text, p_setup text, p_action text, p_expected text DEFAULT '42501'
)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  before_state jsonb;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  before_state := stratum_test_lab.staff_snapshot();
  BEGIN
    IF p_setup IS NOT NULL AND p_setup <> '' THEN EXECUTE p_setup; END IF;
    PERFORM stratum_test_lab.staff_expect_sqlstate(p_label, p_action, p_expected);
    RAISE EXCEPTION USING ERRCODE = 'ST004', MESSAGE = 'Rollback synthetic denial setup';
  EXCEPTION WHEN SQLSTATE 'ST004' THEN NULL;
  END;
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot() = before_state,
    p_label || ': fixture restored');
END;
$function$;
CREATE FUNCTION stratum_test_lab.staff_case(p_label text, p_sql text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  before_state jsonb;
  before_role name := current_user;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  IF p_label IS NULL OR p_label !~ '^[a-z0-9][a-z0-9-]{0,79}$' OR p_sql IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Invalid synthetic staff case';
  END IF;
  before_state := stratum_test_lab.staff_snapshot();
  BEGIN
    EXECUTE p_sql;
    -- This flush checks nested success cleanup only. It is NOT evidence of a real
    -- outer COMMIT or observed concurrency; the separate campaign authors those.
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION USING ERRCODE = 'ST004', MESSAGE = 'Rollback successful synthetic case';
  EXCEPTION WHEN SQLSTATE 'ST004' THEN NULL;
  END;
  PERFORM stratum_test_lab.assert_true(current_user = before_role, p_label || ': role restored');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot() = before_state,
    p_label || ': fixture restored');
END;
$function$;
CREATE FUNCTION stratum_test_lab.staff_session_id(p_fixture text)
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $function$
DECLARE
  result uuid;
BEGIN
  SELECT s.session_id INTO result FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = p_fixture;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Unknown synthetic staff session';
  END IF;
  RETURN result;
END;
$function$;
CREATE FUNCTION stratum_test_lab.staff_begin(
  p_operation text, p_target text, p_fixture text DEFAULT 'owner-current',
  p_purpose text DEFAULT 'security',
  p_correlation uuid DEFAULT '60000000-0000-4000-8000-000000000001'::uuid
)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  fixture stratum_test_lab.staff_fixture_sessions;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  SELECT s.* INTO fixture FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = p_fixture;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Unknown synthetic staff session'; END IF;
  PERFORM app_private.begin_staff_operation(fixture.handle_digest, fixture.user_id, fixture.auth_session_id,
    p_operation, p_target, p_purpose, p_correlation);
END;
$function$;
CREATE FUNCTION stratum_test_lab.staff_prepare_challenge(
  p_fixture text DEFAULT 'owner-current',
  p_challenge uuid DEFAULT '70000000-0000-4000-8000-000000000001'::uuid
)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  factor_id uuid;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  SELECT s.auth_factor_id INTO factor_id FROM stratum_test_lab.staff_fixture_sessions AS fixture
    JOIN app_private.staff_sessions AS s ON s.id = fixture.session_id WHERE fixture.fixture_name = p_fixture;
  IF NOT FOUND OR factor_id IS NULL OR p_challenge IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Synthetic challenge fixture is required';
  END IF;
  -- Refresh ONLY a fictitious lab challenge immediately before a case. No signed
  -- response or Auth challenge provenance is manufactured or claimed by this helper.
  INSERT INTO auth.mfa_challenges AS c (id, factor_id, verified_at)
    VALUES (p_challenge, factor_id, pg_catalog.clock_timestamp() - interval '1 second')
    ON CONFLICT (id) DO UPDATE SET factor_id = EXCLUDED.factor_id, verified_at = EXCLUDED.verified_at;
END;
$function$;
CREATE FUNCTION stratum_test_lab.staff_step_up(
  p_operation text, p_target text, p_fixture text DEFAULT 'owner-current',
  p_challenge uuid DEFAULT '70000000-0000-4000-8000-000000000001'::uuid
)
RETURNS timestamptz LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  fixture stratum_test_lab.staff_fixture_sessions;
  factor_id uuid;
BEGIN
  PERFORM stratum_test_lab.staff_prepare_challenge(p_fixture, p_challenge);
  SELECT s.* INTO fixture FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = p_fixture;
  SELECT s.auth_factor_id INTO factor_id FROM app_private.staff_sessions AS s WHERE s.id = fixture.session_id;
  RETURN app_private.record_staff_step_up(fixture.handle_digest, fixture.user_id, fixture.auth_session_id,
    p_operation, p_target, 'security', p_challenge, factor_id);
END;
$function$;
REVOKE ALL ON ALL TABLES IN SCHEMA stratum_test_lab FROM PUBLIC, anon, authenticated,
  service_role, stratum_migrator, stratum_admin, stratum_ingest, stratum_payment,
  stratum_outbox, stratum_demo, stratum_bootstrap;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA stratum_test_lab FROM PUBLIC, anon, authenticated,
  service_role, stratum_migrator, stratum_admin, stratum_ingest, stratum_payment,
  stratum_outbox, stratum_demo, stratum_bootstrap;
COMMIT;
