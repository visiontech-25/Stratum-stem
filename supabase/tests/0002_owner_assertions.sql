-- SYNTHETIC OWNER ASSERTIONS ONLY. NEVER APPLY TO SUPABASE/HOSTED DATABASES.
-- Explicit input to the application-owned disposable-cluster harness.
-- Requires 0000_auth_fixture, roles, operator Auth bridge, identity storage,
-- owner guards, installer and seeds, in that order.
-- Every successful synthetic ceremony below is rolled back; no real owner is supplied.
DO $guard$
BEGIN
  IF session_user <> 'stratum_test_operator'
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only) THEN
    RAISE EXCEPTION 'Owner assertions require the harness-owned synthetic cluster';
  END IF;
END;
$guard$;
BEGIN;

-- Fixture mutation and ceremony denial occur in separate nested subtransactions.
-- Dynamic SQL is LAB ONLY, security-invoker, and never an application operation.
CREATE FUNCTION stratum_test_lab.bootstrap_denied(
  p_label text, p_setup text DEFAULT '', p_expected text DEFAULT '42501',
  p_owner uuid DEFAULT '00000000-0000-4000-8000-000000000001',
  p_session uuid DEFAULT '20000000-0000-4000-8000-000000000001',
  p_name text DEFAULT 'Synthetic ceremony name', p_review text DEFAULT 'SYNTHETIC-REVIEW'
) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  before_state jsonb := stratum_test_lab.snapshot();
BEGIN
  BEGIN
    IF p_setup <> '' THEN EXECUTE p_setup; END IF;
    PERFORM stratum_test_lab.expect_sqlstate(p_label,
      format('SELECT app_private.operator_establish_owner(%L::uuid, %L::uuid, %L, %L)',
        p_owner, p_session, p_name, p_review), p_expected);
    RAISE EXCEPTION USING ERRCODE = 'ST003', MESSAGE = 'Rollback synthetic fixture mutation';
  EXCEPTION WHEN SQLSTATE 'ST003' THEN NULL;
  END;
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.snapshot() = before_state,
    p_label || ': fixture restored');
END;
$function$;
REVOKE ALL ON FUNCTION stratum_test_lab.bootstrap_denied(text, text, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, stratum_migrator, stratum_admin,
    stratum_ingest, stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;

SELECT stratum_test_lab.bootstrap_denied('missing owner', '', '22023', NULL);
SELECT stratum_test_lab.bootstrap_denied('missing session', '', '22023',
  p_session => NULL);
SELECT stratum_test_lab.bootstrap_denied('missing name', '', '22023', p_name => NULL);
SELECT stratum_test_lab.bootstrap_denied('blank name', '', '22023', p_name => '   ');
SELECT stratum_test_lab.bootstrap_denied('oversized name', '', '22023', p_name => repeat('x', 121));
SELECT stratum_test_lab.bootstrap_denied('control character name', '', '22023', p_name => E'name\n');
SELECT stratum_test_lab.bootstrap_denied('missing review', '', '22023', p_review => NULL);
SELECT stratum_test_lab.bootstrap_denied('invalid review', '', '22023', p_review => 'secret value');
SELECT stratum_test_lab.bootstrap_denied('oversized review', '', '22023', p_review => repeat('X', 81));
SELECT stratum_test_lab.bootstrap_denied('unknown owner', '', '42501',
  p_owner => '00000000-0000-4000-8000-000000000099');
SELECT stratum_test_lab.bootstrap_denied('unknown session', '', '42501',
  p_session => '20000000-0000-4000-8000-000000000099');
SELECT stratum_test_lab.bootstrap_denied('other identity session', '', '42501',
  p_session => '20000000-0000-4000-8000-000000000002');

SELECT stratum_test_lab.bootstrap_denied('unverified email',
  $$UPDATE auth.users SET email_confirmed_at = NULL WHERE id = '00000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('future email confirmation',
  $$UPDATE auth.users SET email_confirmed_at = clock_timestamp() + interval '1 day'
    WHERE id = '00000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('banned identity',
  $$UPDATE auth.users SET banned_until = clock_timestamp() + interval '1 day'
    WHERE id = '00000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('missing email',
  $$UPDATE auth.users SET email = NULL WHERE id = '00000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('AAL1 session',
  $$UPDATE auth.sessions SET aal = 'aal1' WHERE id = '20000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('expired session',
  $$UPDATE auth.sessions SET not_after = clock_timestamp() - interval '1 second'
    WHERE id = '20000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('missing current factor',
  $$UPDATE auth.sessions SET factor_id = NULL WHERE id = '20000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('other identity factor',
  $$UPDATE auth.sessions SET factor_id = '10000000-0000-4000-8000-000000000002'
    WHERE id = '20000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('unverified factor',
  $$UPDATE auth.mfa_factors SET status = 'unverified' WHERE id = '10000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('non-TOTP factor',
  $$UPDATE auth.mfa_factors SET factor_type = 'phone' WHERE id = '10000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('missing staff assent',
  $$DELETE FROM app_private.legal_acceptances WHERE user_id = '00000000-0000-4000-8000-000000000001'
    AND document_id = '30000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('wrong acceptance kind',
  $$UPDATE app_private.legal_acceptances SET acceptance_kind = 'privacy_acknowledgement'
    WHERE user_id = '00000000-0000-4000-8000-000000000001'
      AND document_id = '30000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('future assent',
  $$UPDATE app_private.legal_acceptances SET accepted_at = clock_timestamp() + interval '1 day'
    WHERE user_id = '00000000-0000-4000-8000-000000000001'
      AND document_id = '30000000-0000-4000-8000-000000000002'$$);
SELECT stratum_test_lab.bootstrap_denied('assent predates current document',
  $$UPDATE app_private.legal_acceptances SET accepted_at = clock_timestamp() - interval '3 hours'
    WHERE user_id = '00000000-0000-4000-8000-000000000001'
      AND document_id = '30000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('future staff document',
  $$UPDATE app_private.legal_documents SET effective_at = clock_timestamp() + interval '1 day'
    WHERE id = '30000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('retired staff document',
  $$UPDATE app_private.legal_documents SET retired_at = clock_timestamp()
    WHERE id = '30000000-0000-4000-8000-000000000001'$$);
SELECT stratum_test_lab.bootstrap_denied('customer assent does not replace staff assent',
  $$DELETE FROM app_private.legal_acceptances WHERE user_id = '00000000-0000-4000-8000-000000000001'
    AND document_id IN ('30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002')$$);

-- A required-audit insertion failure must abort promotion, registry, closure and revocation.
-- This lab-only constraint is installed and removed by subtransaction rollback.
SELECT stratum_test_lab.bootstrap_denied('required audit failure',
  $$ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_reject_bootstrap_audit
    CHECK (operation <> 'owner.bootstrap')$$, '23514');

DO $tests$
DECLARE
  before_state jsonb := stratum_test_lab.snapshot();
  old_profile jsonb;
  current_profile jsonb;
  actor_role text;
  denied_statement text;
BEGIN
  PERFORM stratum_test_lab.assert_true(
    NOT EXISTS (SELECT 1 FROM app_private.permanent_owner)
      AND EXISTS (SELECT 1 FROM app_private.bootstrap_state WHERE singleton AND NOT closed),
    'fresh synthetic bootstrap is open');
  SELECT to_jsonb(p) INTO old_profile FROM app_private.profiles AS p
    WHERE p.id = '00000000-0000-4000-8000-000000000001';
  BEGIN
    PERFORM stratum_test_lab.assert_true(app_private.operator_establish_owner(
      '00000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
      'Do not overwrite existing profile', 'SYNTHETIC-PRESERVATION') =
        '00000000-0000-4000-8000-000000000001'::uuid, 'bootstrap returns exact synthetic UUID');
    SELECT to_jsonb(p) INTO current_profile FROM app_private.profiles AS p
      WHERE p.id = '00000000-0000-4000-8000-000000000001';
    PERFORM stratum_test_lab.assert_true(
      (current_profile - ARRAY['email', 'membership_kind', 'role', 'is_active', 'version', 'updated_at']) =
      (old_profile - ARRAY['email', 'membership_kind', 'role', 'is_active', 'version', 'updated_at']),
      'existing identity, name, public identity, creation time, title, skills and publication are preserved');
    PERFORM stratum_test_lab.assert_true(current_profile->>'email' = 'owner-a@stratum.test.invalid'
      AND current_profile->>'role' = 'superuser' AND current_profile->>'membership_kind' = 'cofounder'
      AND (current_profile->>'is_active')::boolean
      AND (current_profile->>'version')::integer = (old_profile->>'version')::integer + 1,
      'only intended membership promotion and current verified email');
    PERFORM stratum_test_lab.assert_true(
      (stratum_test_lab.snapshot()->'customers') = (before_state->'customers')
      AND (stratum_test_lab.snapshot()->'legal') = (before_state->'legal')
      AND (stratum_test_lab.snapshot()->'consent') = (before_state->'consent')
      AND (stratum_test_lab.snapshot()->'auth_users') = (before_state->'auth_users'),
      'customer, legal, consent and Auth identity history retained');
    PERFORM stratum_test_lab.assert_true(
      (SELECT count(*) = 1 FROM app_private.permanent_owner)
      AND (SELECT count(*) = 1 FROM app_private.profiles WHERE role = 'superuser')
      AND EXISTS (SELECT 1 FROM app_private.bootstrap_state WHERE singleton AND closed AND closed_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM app_private.bootstrap_contexts)
      AND EXISTS (SELECT 1 FROM app_private.staff_sessions WHERE handle_digest = repeat('a', 64) AND revoked_at IS NOT NULL),
      'singleton closure, context cleanup and preexisting session revocation');
    PERFORM stratum_test_lab.assert_true(
      (SELECT count(*) = 1 FROM app_private.audit_events WHERE operation = 'owner.bootstrap'
        AND actor_id = '00000000-0000-4000-8000-000000000001'
        AND target_id = actor_id AND outcome = 'committed'
        AND safe_details = '{"review_reference":"SYNTHETIC-PRESERVATION","operator_only":true}'::jsonb),
      'UUID-targeted required sanitized audit');

    PERFORM stratum_test_lab.expect_sqlstate('repeat establishment',
      $$SELECT app_private.operator_establish_owner('00000000-0000-4000-8000-000000000001',
        '20000000-0000-4000-8000-000000000001', 'Synthetic owner', 'SYNTHETIC-REPEAT')$$, '23514');
    PERFORM stratum_test_lab.expect_sqlstate('replacement establishment',
      $$SELECT app_private.operator_establish_owner('00000000-0000-4000-8000-000000000002',
        '20000000-0000-4000-8000-000000000002', 'Synthetic replacement', 'SYNTHETIC-REPLACE')$$, '23514');

    FOREACH denied_statement IN ARRAY ARRAY[
      $$DELETE FROM app_private.profiles WHERE role = 'superuser'$$,
      $$DELETE FROM app_private.profiles$$,
      $$UPDATE app_private.profiles SET role = 'editor' WHERE role = 'superuser'$$,
      $$UPDATE app_private.profiles SET is_active = false WHERE role = 'superuser'$$,
      $$UPDATE app_private.profiles SET membership_kind = 'staff' WHERE role = 'superuser'$$,
      $$UPDATE app_private.profiles SET id = '00000000-0000-4000-8000-000000000002' WHERE role = 'superuser'$$,
      $$UPDATE app_private.profiles SET public_profile_id = gen_random_uuid() WHERE role = 'superuser'$$,
      $$UPDATE app_private.profiles SET created_at = clock_timestamp() WHERE role = 'superuser'$$,
      $$UPDATE app_private.profiles SET is_active = false$$,
      $$WITH removed AS (DELETE FROM app_private.profiles RETURNING id) SELECT count(*) FROM removed$$,
      $$MERGE INTO app_private.profiles AS p USING (SELECT '00000000-0000-4000-8000-000000000001'::uuid AS id) AS s
        ON p.id = s.id WHEN MATCHED THEN DELETE$$,
      $$INSERT INTO app_private.profiles (id, email, full_name, role, membership_kind, is_active)
        VALUES ('00000000-0000-4000-8000-000000000002', 'owner-b@stratum.test.invalid', 'Second synthetic owner', 'superuser', 'cofounder', true)$$,
      $$INSERT INTO app_private.profiles (id, email, full_name, role, membership_kind, is_active)
        VALUES ('00000000-0000-4000-8000-000000000002', 'owner-b@stratum.test.invalid', 'Inactive second owner', 'superuser', 'cofounder', false)$$,
      $$DELETE FROM app_private.permanent_owner$$,
      $$UPDATE app_private.permanent_owner SET owner_id = owner_id$$,
      $$UPDATE app_private.permanent_owner SET owner_id = '00000000-0000-4000-8000-000000000002'$$,
      $$INSERT INTO app_private.permanent_owner (owner_id) VALUES ('00000000-0000-4000-8000-000000000002')$$,
      $$DELETE FROM app_private.bootstrap_state$$,
      $$INSERT INTO app_private.bootstrap_state (singleton) VALUES (true)$$,
      $$UPDATE app_private.bootstrap_state SET closed = false, closed_at = NULL$$,
      $$UPDATE app_private.bootstrap_state SET closed = true$$,
      $$TRUNCATE app_private.profiles CASCADE$$,
      $$TRUNCATE app_private.permanent_owner$$,
      $$TRUNCATE app_private.bootstrap_state$$,
      $$TRUNCATE app_private.bootstrap_contexts$$,
      $$TRUNCATE auth.users CASCADE$$
    ] LOOP
      PERFORM stratum_test_lab.expect_sqlstate('protected direct/bulk/indirect path: ' || denied_statement,
        denied_statement, '23514');
    END LOOP;
    PERFORM stratum_test_lab.expect_sqlstate('Auth owner deletion',
      $$DELETE FROM auth.users WHERE id = '00000000-0000-4000-8000-000000000001'$$, '23503');
    PERFORM stratum_test_lab.expect_sqlstate('Auth owner UUID replacement',
      $$UPDATE auth.users SET id = '00000000-0000-4000-8000-000000000099'
        WHERE id = '00000000-0000-4000-8000-000000000001'$$, '23503');
    PERFORM stratum_test_lab.expect_sqlstate('nonowner public identity mutation',
      $$UPDATE app_private.profiles SET public_profile_id = gen_random_uuid()
        WHERE id = '00000000-0000-4000-8000-000000000003'$$, '23514');

    -- Actual role changes and public JWT/GUC spoofing, not just privilege inspection.
    FOREACH actor_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'stratum_admin',
      'stratum_ingest', 'stratum_payment', 'stratum_outbox', 'stratum_demo'] LOOP
      PERFORM stratum_test_lab.expect_sqlstate(actor_role || ': direct owner function denied',
        format($sql$DO $call$ BEGIN SET LOCAL ROLE %I;
          PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","aal":"aal2","role":"superuser"}', true);
          PERFORM set_config('app_private.user_id', '00000000-0000-4000-8000-000000000001', true);
          PERFORM app_private.operator_establish_owner('00000000-0000-4000-8000-000000000002',
            '20000000-0000-4000-8000-000000000002', 'Synthetic replacement', 'SYNTHETIC-SPOOF');
        END $call$$sql$, actor_role), '42501');
      PERFORM stratum_test_lab.expect_sqlstate(actor_role || ': private table denied',
        format('DO $call$ BEGIN SET LOCAL ROLE %I; PERFORM id FROM app_private.profiles; END $call$', actor_role), '42501');
    END LOOP;

    -- Recovery changes credentials on the SAME Auth UUID; it cannot remove membership.
    UPDATE auth.users SET email = 'synthetic-recovered@stratum.test.invalid', banned_until = NULL
      WHERE id = '00000000-0000-4000-8000-000000000001';
    UPDATE auth.sessions SET not_after = clock_timestamp() - interval '1 second'
      WHERE user_id = '00000000-0000-4000-8000-000000000001';
    UPDATE app_private.profiles SET display_title = 'Updated synthetic profile' WHERE role = 'superuser';
    SET CONSTRAINTS ALL IMMEDIATE;
    PERFORM stratum_test_lab.assert_true(EXISTS (
      SELECT 1 FROM app_private.permanent_owner AS o JOIN app_private.profiles AS p ON p.id = o.owner_id
      WHERE p.id = '00000000-0000-4000-8000-000000000001' AND p.is_active
        AND p.role = 'superuser' AND p.membership_kind = 'cofounder'),
      'same-UUID recovery/session expiry preserves permanent membership');
    RAISE EXCEPTION USING ERRCODE = 'ST003', MESSAGE = 'Rollback synthetic successful ceremony';
  EXCEPTION WHEN SQLSTATE 'ST003' THEN NULL;
  END;
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.snapshot() = before_state,
    'successful ceremony and recovery rollback restores enumerated state');

  -- New-profile establishment has no preexisting customer to invent or rewrite.
  BEGIN
    PERFORM app_private.operator_establish_owner('00000000-0000-4000-8000-000000000002',
      '20000000-0000-4000-8000-000000000002', '  New synthetic owner  ', 'SYNTHETIC-NEW');
    PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.profiles
      WHERE id = '00000000-0000-4000-8000-000000000002' AND full_name = 'New synthetic owner'
        AND role = 'superuser' AND membership_kind = 'cofounder' AND is_active AND NOT show_on_team_page),
      'new synthetic owner retains default-off publication');
    PERFORM stratum_test_lab.assert_true((stratum_test_lab.snapshot()->'customers') = before_state->'customers',
      'owner ceremony does not manufacture customer onboarding');
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION USING ERRCODE = 'ST003', MESSAGE = 'Rollback new synthetic owner';
  EXCEPTION WHEN SQLSTATE 'ST003' THEN NULL;
  END;
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.snapshot() = before_state, 'new owner rollback');
END;
$tests$;
COMMIT;
