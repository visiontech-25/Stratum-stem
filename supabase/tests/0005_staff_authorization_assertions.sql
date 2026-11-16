-- SYNTHETIC STAFF AUTHORIZATION ASSERTIONS ONLY. NEVER APPLY TO A HOSTED DATABASE.
-- Separate staff branch: load through tests/0004_staff_seed.sql first. Do not
-- add the staff seed to the owner-only branch. All SQL below is unexecuted source.
-- Nested rollback/constraint checks are NOT real outer-COMMIT or concurrency
-- evidence. The separate tests/0007_staff_transactions.sql campaign source is
-- authored; its actual outer-COMMIT/concurrency execution remains NOT RUN.
-- These fictitious Auth rows/challenges establish no signed-session provenance,
-- hosted original-issuance semantics, verified TLS or credential/process isolation.
BEGIN;
SELECT stratum_test_lab.staff_guard();

-- The current branch deliberately has no runtime grants. A later narrowly
-- granted runtime campaign must be separate; never weaken these baseline checks.
DO $roles$
DECLARE
  caller text;
  private_table text;
  private_call text;
BEGIN
  FOREACH caller IN ARRAY ARRAY['anon','authenticated','service_role','stratum_admin',
    'stratum_ingest','stratum_payment','stratum_outbox','stratum_demo','stratum_bootstrap'] LOOP
    PERFORM stratum_test_lab.assert_true(EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles AS r WHERE r.rolname = caller
        AND NOT r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls), caller || ': restricted synthetic role');
    FOREACH private_table IN ARRAY ARRAY['staff_sessions','step_up_grants','operation_contexts',
      'staff_operation_receipts','staff_operation_policies','staff_mfa_verifications',
      'staff_auth_session_revocations','staff_identity_revocations'] LOOP
      PERFORM stratum_test_lab.assert_true(EXISTS (
        SELECT 1 FROM pg_catalog.pg_class AS c JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'app_private' AND c.relname = private_table AND c.relrowsecurity),
        private_table || ': RLS enabled');
      PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-' || pg_catalog.replace(private_table, '_', '-') || '-read',
        pg_catalog.format('SET LOCAL ROLE %I; SELECT count(*) FROM app_private.%I', caller, private_table));
      PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-' || pg_catalog.replace(private_table, '_', '-') || '-delete',
        pg_catalog.format('SET LOCAL ROLE %I; DELETE FROM app_private.%I WHERE false', caller, private_table));
      PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-' || pg_catalog.replace(private_table, '_', '-') || '-truncate',
        pg_catalog.format('SET LOCAL ROLE %I; TRUNCATE app_private.%I', caller, private_table));
    END LOOP;
    FOREACH private_call IN ARRAY ARRAY[
      'app_private.require_live_staff_identity(NULL::uuid,NULL::uuid)',
      'app_private.require_live_staff_session(NULL::text,NULL::uuid,NULL::uuid)',
      'app_private.admit_staff_session(NULL::text,NULL::uuid,NULL::uuid)',
      'app_private.record_staff_step_up(NULL::text,NULL::uuid,NULL::uuid,NULL::text,NULL::text,NULL::text,NULL::uuid,NULL::uuid)',
      'app_private.begin_staff_operation(NULL::text,NULL::uuid,NULL::uuid,NULL::text,NULL::text,NULL::text,NULL::uuid)',
      'app_private.require_staff_context()', 'app_private.verified_staff_id()', 'app_private.verified_aal2()',
      'app_private.is_superuser()', 'app_private.is_cofounder()',
      'app_private.can_edit(''site_content'')', 'app_private.can_manage_membership(''staff'',''update'')',
      'app_private.consume_staff_operation(''sessions.list'',''security'')', 'app_private.finish_staff_operation()',
      'app_private.staff_list_sessions()', 'app_private.staff_logout()',
      'app_private.staff_revoke_session(NULL::uuid)', 'app_private.staff_revoke_all_sessions()',
      'app_private.write_staff_auth_session_revocation(NULL::uuid,NULL::uuid,''logout'',NULL::uuid)',
      'app_private.write_staff_identity_revocation(NULL::uuid,''all_sessions'',NULL::uuid)'] LOOP
      PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-fixed-call-' ||
        pg_catalog.replace(pg_catalog.split_part(pg_catalog.split_part(private_call, '.', 2), '(', 1), '_', '-'),
        pg_catalog.format('SET LOCAL ROLE %I; SELECT %s', caller, private_call));
    END LOOP;
    PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-receipt-forge', pg_catalog.format(
      'SET LOCAL ROLE %I; INSERT INTO app_private.staff_operation_receipts (transaction_id,backend_pid,created_at) VALUES (pg_catalog.pg_current_xact_id()::text::bigint,pg_catalog.pg_backend_pid(),pg_catalog.clock_timestamp())', caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-receipt-update', pg_catalog.format(
      'SET LOCAL ROLE %I; UPDATE app_private.staff_operation_receipts SET consumed_at = NULL WHERE false', caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-auth-denial-forge', pg_catalog.format(
      'SET LOCAL ROLE %I; INSERT INTO app_private.staff_auth_session_revocations (user_id,auth_session_id,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''logout'',''60000000-0000-4000-8000-000000000001'')', caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-identity-denial-forge', pg_catalog.format(
      'SET LOCAL ROLE %I; INSERT INTO app_private.staff_identity_revocations (user_id,auth_sessions_issued_through,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',pg_catalog.clock_timestamp(),''all_sessions'',''60000000-0000-4000-8000-000000000001'')', caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-lab-dispatch-denied',
      pg_catalog.format('SET LOCAL ROLE %I; SELECT stratum_test_lab.staff_guard()', caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate(pg_catalog.replace(caller, '_', '-') || '-raw-auth-denied',
      pg_catalog.format('SET LOCAL ROLE %I; SELECT id,created_at FROM auth.sessions', caller));
  END LOOP;
END;
$roles$;

DO $no_context$
DECLARE invocation text;
BEGIN
  FOREACH invocation IN ARRAY ARRAY['require_staff_context()', 'verified_staff_id()', 'verified_aal2()',
    'is_superuser()', 'is_cofounder()', 'can_edit(''site_content'')',
    'can_manage_membership(''staff'',''update'')', 'consume_staff_operation(''sessions.list'',''security'')',
    'finish_staff_operation()', 'staff_list_sessions()', 'staff_logout()',
    'staff_revoke_session(NULL::uuid)', 'staff_revoke_all_sessions()'] LOOP
    PERFORM stratum_test_lab.staff_expect_sqlstate('no-context-' || pg_catalog.replace(pg_catalog.split_part(invocation, '(', 1), '_', '-'),
      'SELECT app_private.' || invocation);
  END LOOP;
END;
$no_context$;
SELECT stratum_test_lab.staff_denied('synthetic-claims-do-not-bind', $setup$
  SELECT pg_catalog.set_config('request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-000000000001","aal":"aal2","role":"authenticated","is_superuser":true}', true);
  SELECT pg_catalog.set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
  SELECT pg_catalog.set_config('request.jwt.claim.aal', 'aal2', true);
  SELECT pg_catalog.set_config('app_private.staff_verified', 'true', true);
$setup$, 'SELECT app_private.verified_staff_id()');
-- This is deliberately NOT a signed public JWT integration test.
SELECT stratum_test_lab.staff_denied('public-synthetic-claims-denied', $setup$
  SELECT pg_catalog.set_config('request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-000000000001","aal":"aal2","role":"authenticated"}', true);
$setup$, 'SET LOCAL ROLE authenticated; SELECT app_private.staff_list_sessions()');

-- Mutate only the non-owner cofounder. Each denial preserves the complete state
-- of the mutation, then restores the entire fixture, including audit and receipts.
DO $live_identity$
DECLARE check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('identity-profile-missing', 'DELETE FROM app_private.profiles WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-inactive-member', 'UPDATE app_private.profiles SET is_active = false WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-unverified-email', 'UPDATE auth.users SET email_confirmed_at = NULL WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-future-confirmation', 'UPDATE auth.users SET email_confirmed_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-blank-email', 'UPDATE auth.users SET email = ''  '' WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-null-email', 'UPDATE auth.users SET email = NULL WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-overlong-email', 'UPDATE auth.users SET email = repeat(''x'',321) WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-banned', 'UPDATE auth.users SET banned_until = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-aal1', 'UPDATE auth.sessions SET aal = ''aal1'' WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-null-aal', 'UPDATE auth.sessions SET aal = NULL WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-expired-auth-session', 'UPDATE auth.sessions SET not_after = pg_catalog.clock_timestamp() - interval ''1 second'' WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-missing-auth-session', 'DELETE FROM auth.sessions WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-wrong-auth-user', 'UPDATE auth.sessions SET user_id = ''00000000-0000-4000-8000-000000000003'' WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-null-original-issuance', 'UPDATE auth.sessions SET created_at = NULL WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-infinite-original-issuance', 'UPDATE auth.sessions SET created_at = ''infinity'' WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-negative-infinite-issuance', 'UPDATE auth.sessions SET created_at = ''-infinity'' WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-future-original-issuance', 'UPDATE auth.sessions SET created_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-null-factor', 'UPDATE auth.sessions SET factor_id = NULL WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-other-users-factor', 'UPDATE auth.sessions SET factor_id = ''10000000-0000-4000-8000-000000000001'' WHERE id = ''20000000-0000-4000-8000-000000000002'''),
    ('identity-unverified-factor', 'UPDATE auth.mfa_factors SET status = ''unverified'' WHERE id = ''10000000-0000-4000-8000-000000000002'''),
    ('identity-non-totp-factor', 'UPDATE auth.mfa_factors SET factor_type = ''phone'' WHERE id = ''10000000-0000-4000-8000-000000000002'''),
    ('identity-factor-owner-mismatch', 'UPDATE auth.mfa_factors SET user_id = ''00000000-0000-4000-8000-000000000003'' WHERE id = ''10000000-0000-4000-8000-000000000002'''),
    ('identity-missing-current-assent', 'DELETE FROM app_private.legal_acceptances WHERE user_id = ''00000000-0000-4000-8000-000000000002'' AND document_id = ''30000000-0000-4000-8000-000000000001'''),
    ('identity-future-assent', 'UPDATE app_private.legal_acceptances SET accepted_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE user_id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-assent-before-document', 'UPDATE app_private.legal_acceptances SET accepted_at = pg_catalog.clock_timestamp() - interval ''1 day'' WHERE user_id = ''00000000-0000-4000-8000-000000000002'''),
    ('identity-wrong-assent-kind', 'UPDATE app_private.legal_acceptances SET acceptance_kind = ''privacy_acknowledgement'' WHERE user_id = ''00000000-0000-4000-8000-000000000002'' AND document_id = ''30000000-0000-4000-8000-000000000001'''),
    ('identity-retired-policy', 'UPDATE app_private.legal_documents SET retired_at = pg_catalog.clock_timestamp() WHERE id = ''30000000-0000-4000-8000-000000000001'''),
    ('identity-future-effective-policy', 'UPDATE app_private.legal_documents SET effective_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = ''30000000-0000-4000-8000-000000000001''')
  ) AS cases(label, setup) LOOP
    PERFORM stratum_test_lab.staff_denied(check_case.label, check_case.setup,
      'SELECT app_private.require_live_staff_session(repeat(''d'',64),''00000000-0000-4000-8000-000000000002'',''20000000-0000-4000-8000-000000000002'')');
  END LOOP;
END;
$live_identity$;
SELECT stratum_test_lab.staff_denied('matching-email-does-not-create-membership', $setup$
  INSERT INTO auth.users (id,email,email_confirmed_at)
    VALUES ('00000000-0000-4000-8000-000000000004','owner-a@stratum.test.invalid',pg_catalog.clock_timestamp() - interval '1 hour');
  INSERT INTO auth.mfa_factors (id,user_id,factor_type,status)
    VALUES ('10000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000004','totp','verified');
  INSERT INTO auth.sessions (id,user_id,aal,factor_id,created_at)
    VALUES ('20000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000004','aal2',
      '10000000-0000-4000-8000-000000000004',pg_catalog.clock_timestamp() - interval '1 minute');
$setup$, 'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000004'',''20000000-0000-4000-8000-000000000004'')');
SELECT stratum_test_lab.staff_denied('factor-rotation-does-not-rebind-handle', $setup$
  INSERT INTO auth.mfa_factors (id,user_id,factor_type,status)
    VALUES ('10000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000002','totp','verified');
  UPDATE auth.sessions SET factor_id = '10000000-0000-4000-8000-000000000102'
    WHERE id = '20000000-0000-4000-8000-000000000002';
$setup$, 'SELECT app_private.require_live_staff_session(repeat(''d'',64),''00000000-0000-4000-8000-000000000002'',''20000000-0000-4000-8000-000000000002'')');

DO $private_session$
DECLARE check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('private-session-revoked', 'UPDATE app_private.staff_sessions SET revoked_at = pg_catalog.clock_timestamp() WHERE handle_digest = repeat(''d'',64)'),
    ('private-session-not-aal2', 'UPDATE app_private.staff_sessions SET aal2 = false WHERE handle_digest = repeat(''d'',64)'),
    ('private-session-unbound-factor', 'UPDATE app_private.staff_sessions SET auth_factor_id = NULL WHERE handle_digest = repeat(''d'',64)'),
    ('private-session-future-seen', 'UPDATE app_private.staff_sessions SET last_seen_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE handle_digest = repeat(''d'',64)'),
    ('private-session-future-created', 'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() + interval ''1 hour'', last_seen_at = pg_catalog.clock_timestamp() + interval ''1 hour'', absolute_expires_at = pg_catalog.clock_timestamp() + interval ''2 hours'' WHERE handle_digest = repeat(''d'',64)'),
    ('private-session-inactive', 'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() - interval ''2 hours'', last_seen_at = pg_catalog.clock_timestamp() - interval ''31 minutes'', absolute_expires_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE handle_digest = repeat(''d'',64)'),
    ('private-session-absolutely-expired', 'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() - interval ''2 hours'', last_seen_at = pg_catalog.clock_timestamp() - interval ''1 hour'', absolute_expires_at = pg_catalog.clock_timestamp() - interval ''1 minute'' WHERE handle_digest = repeat(''d'',64)')
  ) AS cases(label, setup) LOOP
    PERFORM stratum_test_lab.staff_denied(check_case.label, check_case.setup,
      'SELECT app_private.require_live_staff_session(repeat(''d'',64),''00000000-0000-4000-8000-000000000002'',''20000000-0000-4000-8000-000000000002'')');
  END LOOP;
END;
$private_session$;
SELECT stratum_test_lab.staff_expect_sqlstate('private-handle-missing',
  'SELECT app_private.require_live_staff_session(NULL,''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'')');
SELECT stratum_test_lab.staff_expect_sqlstate('private-handle-malformed',
  'SELECT app_private.require_live_staff_session(''invalid'',''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'')');
SELECT stratum_test_lab.staff_expect_sqlstate('private-handle-wrong-identity',
  'SELECT app_private.require_live_staff_session(repeat(''b'',64),''00000000-0000-4000-8000-000000000002'',''20000000-0000-4000-8000-000000000002'')');
SELECT stratum_test_lab.staff_expect_sqlstate('private-handle-wrong-auth-session',
  'SELECT app_private.require_live_staff_session(repeat(''b'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000101'')');
SELECT stratum_test_lab.staff_expect_sqlstate('identity-missing-actor',
  'SELECT app_private.require_live_staff_identity(NULL,''20000000-0000-4000-8000-000000000001'')');
SELECT stratum_test_lab.staff_expect_sqlstate('identity-missing-auth-session',
  'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',NULL)');

DO $binder_inputs$
DECLARE check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('bind-missing-operation', NULL::text, '00000000-0000-4000-8000-000000000001', 'security', '42501'),
    ('bind-unknown-operation', 'sessions.unknown', '00000000-0000-4000-8000-000000000001', 'security', '42501'),
    ('bind-missing-purpose', 'sessions.list', '00000000-0000-4000-8000-000000000001', NULL::text, '42501'),
    ('bind-wrong-purpose', 'sessions.list', '00000000-0000-4000-8000-000000000001', 'own_profile', '42501'),
    ('bind-null-target', 'sessions.list', NULL::text, 'security', '22023'),
    ('bind-empty-target', 'sessions.list', '', 'security', '22023'),
    ('bind-malformed-target', 'sessions.list', 'not-a-uuid', 'security', '22023'),
    ('bind-overlong-target', 'sessions.list', repeat('x',161), 'security', '22023'),
    ('bind-cross-identity-self-target', 'sessions.list', '00000000-0000-4000-8000-000000000002', 'security', '42501'),
    ('bind-unknown-session-target', 'sessions.revoke', '50000000-0000-4000-8000-000000000999', 'security', '42501'),
    ('bind-wrong-directory-target', 'members.directory', 'not-directory', 'membership', '42501'),
    ('bind-step-up-missing', 'sessions.revoke_all', '00000000-0000-4000-8000-000000000001', 'security', '42501')
  ) AS cases(label, operation, target, purpose, expected) LOOP
    PERFORM stratum_test_lab.staff_expect_sqlstate(check_case.label, pg_catalog.format(
      'SELECT stratum_test_lab.staff_begin(%L,%L,''owner-current'',%L)',
      check_case.operation, check_case.target, check_case.purpose), check_case.expected);
  END LOOP;
END;
$binder_inputs$;
SELECT stratum_test_lab.staff_expect_sqlstate('bind-null-correlation',
  'SELECT stratum_test_lab.staff_begin(''sessions.list'',''00000000-0000-4000-8000-000000000001'',''owner-current'',''security'',NULL)');
SELECT stratum_test_lab.staff_expect_sqlstate('bind-noncanonical-uppercase-uuid',
  'SELECT stratum_test_lab.staff_begin(''sessions.revoke'',''50000000-0000-4000-8000-00000000000A'')', '22023');
SELECT stratum_test_lab.staff_expect_sqlstate('bind-cross-person-session',
  'SELECT stratum_test_lab.staff_begin(''sessions.revoke'',stratum_test_lab.staff_session_id(''cofounder-current'')::text)');
SELECT stratum_test_lab.staff_expect_sqlstate('staff-cannot-bind-directory',
  'SELECT stratum_test_lab.staff_begin(''members.directory'',''directory'',''staff-current'',''membership'')');

SELECT stratum_test_lab.staff_case('single-action-context-and-receipt', $sql$
DO $case$
DECLARE context app_private.operation_contexts;
BEGIN
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000001');
  context := app_private.require_staff_context();
  PERFORM stratum_test_lab.assert_true(context.transaction_id = pg_catalog.pg_current_xact_id()::text::bigint
    AND context.backend_pid = pg_catalog.pg_backend_pid() AND context.user_id = '00000000-0000-4000-8000-000000000001'::uuid
    AND context.session_digest = repeat('b',64) AND context.operation = 'sessions.list'
    AND context.target_key = context.user_id::text AND context.purpose = 'security' AND context.challenge_id IS NULL
    AND context.correlation_id = '60000000-0000-4000-8000-000000000001'::uuid, 'literal context binding');
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r
    WHERE r.transaction_id = context.transaction_id AND r.backend_pid = context.backend_pid
      AND r.created_at = context.created_at AND r.consumed_at IS NULL AND r.finished_at IS NULL), 'unconsumed matching receipt');
  PERFORM stratum_test_lab.assert_true((SELECT s.last_seen_at = context.created_at
    FROM app_private.staff_sessions AS s WHERE s.handle_digest = context.session_digest), 'last seen sampled by binder');
  PERFORM stratum_test_lab.assert_true(app_private.verified_staff_id() = context.user_id
    AND app_private.verified_aal2() AND app_private.is_superuser() AND app_private.is_cofounder(), 'owner context helpers');
  PERFORM stratum_test_lab.staff_expect_sqlstate('finish-without-consumption', 'SELECT app_private.finish_staff_operation()');
  PERFORM stratum_test_lab.staff_expect_sqlstate('consume-wrong-operation',
    'SELECT app_private.consume_staff_operation(''sessions.logout'',''security'')');
  PERFORM stratum_test_lab.staff_expect_sqlstate('consume-wrong-purpose',
    'SELECT app_private.consume_staff_operation(''sessions.list'',''membership'')');
  PERFORM stratum_test_lab.staff_expect_sqlstate('consume-null-operation',
    'SELECT app_private.consume_staff_operation(NULL,''security'')');
  PERFORM stratum_test_lab.staff_expect_sqlstate('consume-null-purpose',
    'SELECT app_private.consume_staff_operation(''sessions.list'',NULL)');
  PERFORM stratum_test_lab.staff_expect_sqlstate('live-context-early-constraints', 'SET CONSTRAINTS ALL IMMEDIATE', '23514');
  PERFORM app_private.consume_staff_operation('sessions.list','security');
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r
    WHERE r.transaction_id = context.transaction_id AND r.consumed_at IS NOT NULL AND r.finished_at IS NULL), 'one receipt consumption');
  PERFORM stratum_test_lab.assert_true(app_private.verified_staff_id() = context.user_id, 'helpers usable within consumed fixed action');
  PERFORM stratum_test_lab.staff_expect_sqlstate('second-consumption-denied',
    'SELECT app_private.consume_staff_operation(''sessions.list'',''security'')');
  PERFORM stratum_test_lab.staff_expect_sqlstate('fixed-handler-cannot-consume-again', 'SELECT app_private.staff_list_sessions()');
  PERFORM app_private.finish_staff_operation();
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (SELECT 1 FROM app_private.operation_contexts), 'cleanup removes authority');
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r
    WHERE r.transaction_id = context.transaction_id AND r.backend_pid = context.backend_pid
      AND r.created_at = context.created_at AND r.consumed_at IS NOT NULL AND r.finished_at >= r.consumed_at), 'cleanup retains spent receipt');
  PERFORM stratum_test_lab.staff_expect_sqlstate('helpers-denied-after-finish', 'SELECT app_private.verified_staff_id()');
  PERFORM stratum_test_lab.staff_expect_sqlstate('second-finish-denied', 'SELECT app_private.finish_staff_operation()');
  PERFORM stratum_test_lab.staff_expect_sqlstate('second-bind-after-finish',
    'SELECT stratum_test_lab.staff_begin(''sessions.list'',''00000000-0000-4000-8000-000000000001'')');
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM stratum_test_lab.staff_expect_sqlstate('early-constraints-cannot-erase-receipt',
    'SELECT stratum_test_lab.staff_begin(''sessions.list'',''00000000-0000-4000-8000-000000000001'')');
END;
$case$;
$sql$);

DO $context_tampering$
DECLARE check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('context-receipt-time-mismatch', 'UPDATE app_private.staff_operation_receipts SET created_at = created_at - interval ''1 second'''),
    ('context-receipt-already-finished', 'UPDATE app_private.staff_operation_receipts SET consumed_at = pg_catalog.clock_timestamp(), finished_at = pg_catalog.clock_timestamp()'),
    ('context-stale', 'UPDATE app_private.staff_operation_receipts SET created_at = pg_catalog.transaction_timestamp() - interval ''31 seconds''; UPDATE app_private.operation_contexts SET created_at = pg_catalog.transaction_timestamp() - interval ''31 seconds'''),
    ('context-future', 'UPDATE app_private.staff_operation_receipts SET created_at = pg_catalog.transaction_timestamp() + interval ''1 day''; UPDATE app_private.operation_contexts SET created_at = pg_catalog.transaction_timestamp() + interval ''1 day'''),
    ('context-wrong-user', 'UPDATE app_private.operation_contexts SET user_id = ''00000000-0000-4000-8000-000000000002'''),
    ('context-wrong-handle', 'UPDATE app_private.operation_contexts SET session_digest = repeat(''d'',64)'),
    ('context-wrong-purpose', 'UPDATE app_private.operation_contexts SET purpose = ''own_profile'''),
    ('context-cross-person-target', 'UPDATE app_private.operation_contexts SET target_key = ''00000000-0000-4000-8000-000000000002''')
  ) AS cases(label, setup) LOOP
    PERFORM stratum_test_lab.staff_denied(check_case.label,
      'SELECT stratum_test_lab.staff_begin(''sessions.list'',''00000000-0000-4000-8000-000000000001''); ' || check_case.setup,
      'SELECT app_private.require_staff_context()');
  END LOOP;
END;
$context_tampering$;
-- Row tampering below is synthetic operator setup, NOT observed concurrency.
SELECT stratum_test_lab.staff_denied('context-wrong-transaction-row', $setup$
DO $mutation$
DECLARE context app_private.operation_contexts;
BEGIN
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000001');
  context := app_private.require_staff_context();
  DELETE FROM app_private.operation_contexts;
  DELETE FROM app_private.staff_operation_receipts WHERE transaction_id = context.transaction_id;
  context.transaction_id := context.transaction_id + 1000000;
  INSERT INTO app_private.staff_operation_receipts (transaction_id,backend_pid,created_at)
    VALUES (context.transaction_id,context.backend_pid,context.created_at);
  INSERT INTO app_private.operation_contexts SELECT (context).*;
END;
$mutation$;
$setup$, 'SELECT app_private.require_staff_context()');
SELECT stratum_test_lab.staff_denied('context-wrong-backend-row', $setup$
DO $mutation$
DECLARE context app_private.operation_contexts;
BEGIN
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000001');
  context := app_private.require_staff_context();
  DELETE FROM app_private.operation_contexts;
  DELETE FROM app_private.staff_operation_receipts WHERE transaction_id = context.transaction_id;
  context.backend_pid := context.backend_pid + 1000000;
  INSERT INTO app_private.staff_operation_receipts (transaction_id,backend_pid,created_at)
    VALUES (context.transaction_id,context.backend_pid,context.created_at);
  INSERT INTO app_private.operation_contexts SELECT (context).*;
END;
$mutation$;
$setup$, 'SELECT app_private.require_staff_context()');

SELECT stratum_test_lab.staff_case('ordinary-founder-and-viewer-effective-access', $sql$
DO $case$
DECLARE section_name text;
BEGIN
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000002','cofounder-current');
  PERFORM stratum_test_lab.assert_true(app_private.is_cofounder() AND NOT app_private.is_superuser(), 'ordinary founder is not permanent owner');
  FOREACH section_name IN ARRAY ARRAY['site_content','media','courses','portfolio','faq_testimonials','team_page','inquiries','billing','customers'] LOOP
    PERFORM stratum_test_lab.assert_true(app_private.can_edit(section_name), 'equal ordinary founder access: ' || section_name);
  END LOOP;
  PERFORM stratum_test_lab.staff_expect_sqlstate('effective-access-null-section', 'SELECT app_private.can_edit(NULL)', '22023');
  PERFORM stratum_test_lab.staff_expect_sqlstate('effective-access-unknown-section', 'SELECT app_private.can_edit(''unknown'')', '22023');
  PERFORM app_private.staff_list_sessions();
END;
$case$;
$sql$);
SELECT stratum_test_lab.staff_case('viewer-self-access-does-not-confer-edit-authority', $sql$
DO $case$
DECLARE section_name text;
BEGIN
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000003','staff-current');
  PERFORM stratum_test_lab.assert_true(app_private.verified_staff_id() = '00000000-0000-4000-8000-000000000003'::uuid
    AND app_private.verified_aal2() AND NOT app_private.is_cofounder() AND NOT app_private.is_superuser(), 'viewer only has its own trusted identity');
  FOREACH section_name IN ARRAY ARRAY['site_content','media','courses','portfolio','faq_testimonials','team_page','inquiries','billing','customers'] LOOP
    PERFORM stratum_test_lab.assert_true(NOT app_private.can_edit(section_name), 'viewer cannot edit: ' || section_name);
  END LOOP;
  PERFORM app_private.staff_list_sessions();
END;
$case$;
$sql$);
SELECT stratum_test_lab.staff_case('persisted-founder-classification-cannot-be-hidden', $sql$
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_prepare_challenge('cofounder-current');
  PERFORM app_private.record_staff_step_up(repeat('d',64),'00000000-0000-4000-8000-000000000002',
    '20000000-0000-4000-8000-000000000002','members.reclassify','00000000-0000-4000-8000-000000000002','membership',
    '70000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002');
  PERFORM stratum_test_lab.staff_begin('members.reclassify','00000000-0000-4000-8000-000000000002','cofounder-current','membership');
  PERFORM stratum_test_lab.assert_true(NOT app_private.can_manage_membership('staff','reclassify')
    AND NOT app_private.can_manage_membership('cofounder','reclassify'), 'ordinary founder cannot manage persisted founder');
  PERFORM stratum_test_lab.assert_true(NOT app_private.can_manage_membership('staff','update'), 'membership operation must match context');
  PERFORM stratum_test_lab.staff_expect_sqlstate('membership-invalid-classification',
    'SELECT app_private.can_manage_membership(''superuser'',''reclassify'')', '22023');
  PERFORM app_private.consume_staff_operation('members.reclassify','membership');
  PERFORM app_private.finish_staff_operation();
END;
$case$;
$sql$);
SELECT stratum_test_lab.staff_case('ordinary-founder-manages-only-bounded-staff', $sql$
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_prepare_challenge('cofounder-current');
  PERFORM app_private.record_staff_step_up(repeat('d',64),'00000000-0000-4000-8000-000000000002',
    '20000000-0000-4000-8000-000000000002','members.reclassify','00000000-0000-4000-8000-000000000003','membership',
    '70000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002');
  PERFORM stratum_test_lab.staff_begin('members.reclassify','00000000-0000-4000-8000-000000000003','cofounder-current','membership');
  PERFORM stratum_test_lab.assert_true(app_private.can_manage_membership('staff','reclassify')
    AND NOT app_private.can_manage_membership('cofounder','reclassify'), 'proposed founder classification needs permanent owner');
  PERFORM app_private.consume_staff_operation('members.reclassify','membership');
  PERFORM app_private.finish_staff_operation();
END;
$case$;
$sql$);
SELECT stratum_test_lab.staff_case('permanent-owner-is-not-a-membership-target', $sql$
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_prepare_challenge();
  PERFORM app_private.record_staff_step_up(repeat('b',64),'00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001','members.reclassify','00000000-0000-4000-8000-000000000001','membership',
    '70000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001');
  PERFORM stratum_test_lab.staff_begin('members.reclassify','00000000-0000-4000-8000-000000000001','owner-current','membership');
  PERFORM stratum_test_lab.assert_true(NOT app_private.can_manage_membership('staff','reclassify')
    AND NOT app_private.can_manage_membership('cofounder','reclassify'), 'even owner cannot replace its permanent membership');
  PERFORM app_private.consume_staff_operation('members.reclassify','membership');
  PERFORM app_private.finish_staff_operation();
END;
$case$;
$sql$);

SELECT stratum_test_lab.staff_expect_sqlstate('admission-null-digest',
  'SELECT * FROM app_private.admit_staff_session(NULL,''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')', '22023');
SELECT stratum_test_lab.staff_expect_sqlstate('admission-malformed-digest',
  'SELECT * FROM app_private.admit_staff_session(repeat(''B'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')', '22023');
SELECT stratum_test_lab.staff_expect_sqlstate('admission-second-factor-bound-handle',
  'SELECT * FROM app_private.admit_staff_session(repeat(''f'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'')', '23505');
SELECT stratum_test_lab.staff_denied('admission-fence-survives-private-revocation',
  'UPDATE app_private.staff_sessions SET revoked_at = pg_catalog.clock_timestamp() WHERE handle_digest = repeat(''c'',64)',
  'SELECT * FROM app_private.admit_staff_session(repeat(''f'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000101'')', '23505');
SELECT stratum_test_lab.staff_denied('admission-active-session-cap', $setup$
  INSERT INTO auth.sessions (id,user_id,aal,factor_id,created_at,not_after)
    SELECT ('20000000-0000-4000-8000-' || pg_catalog.lpad((200+n)::text,12,'0'))::uuid,
      '00000000-0000-4000-8000-000000000001'::uuid,'aal2'::auth.aal_level,'10000000-0000-4000-8000-000000000001'::uuid,
      pg_catalog.clock_timestamp() - interval '2 minutes',pg_catalog.clock_timestamp() + interval '1 hour'
      FROM pg_catalog.generate_series(1,8) AS n;
  INSERT INTO app_private.staff_sessions (handle_digest,user_id,auth_session_id,auth_factor_id,aal2,created_at,last_seen_at,absolute_expires_at)
    SELECT pg_catalog.lpad(pg_catalog.to_hex(1000+n),64,'0'),'00000000-0000-4000-8000-000000000001'::uuid,
      ('20000000-0000-4000-8000-' || pg_catalog.lpad((200+n)::text,12,'0'))::uuid,
      '10000000-0000-4000-8000-000000000001'::uuid,true,pg_catalog.clock_timestamp(),
      pg_catalog.clock_timestamp(),pg_catalog.clock_timestamp() + interval '1 hour'
      FROM pg_catalog.generate_series(1,8) AS n;
$setup$, 'SELECT * FROM app_private.admit_staff_session(repeat(''f'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')', '54000');
SELECT stratum_test_lab.staff_denied('admission-required-audit-atomicity', $setup$
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_admission
    CHECK (operation <> 'sessions.admit') NOT VALID;
$setup$, 'SELECT * FROM app_private.admit_staff_session(repeat(''f'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')', '23514');
SELECT stratum_test_lab.staff_case('admission-factor-time-and-required-audit', $sql$
DO $case$
DECLARE admitted record;
BEGIN
  SELECT * INTO admitted FROM app_private.admit_staff_session(repeat('f',64),
    '00000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000102');
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_sessions AS s
    WHERE s.id = admitted.session_id AND s.handle_digest = repeat('f',64)
      AND s.auth_session_id = '20000000-0000-4000-8000-000000000102'::uuid
      AND s.auth_factor_id = '10000000-0000-4000-8000-000000000001'::uuid AND s.aal2
      AND s.created_at = s.last_seen_at AND s.absolute_expires_at = s.created_at + interval '8 hours'
      AND s.absolute_expires_at = admitted.absolute_expires_at AND s.revoked_at IS NULL), 'factor-bound admission and absolute bound');
  PERFORM stratum_test_lab.assert_true((SELECT count(*) = 3 FROM app_private.audit_events AS a
    WHERE a.actor_id = '00000000-0000-4000-8000-000000000001'::uuid AND a.operation = 'sessions.admit'
      AND a.target_id = a.actor_id AND a.outcome = 'committed' AND a.safe_details = '{}'::jsonb), 'required safe admission audit');
END;
$case$;
$sql$);

DO $challenge_denials$
DECLARE check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('step-up-missing-challenge', 'DELETE FROM auth.mfa_challenges'),
    ('step-up-unverified-challenge', 'UPDATE auth.mfa_challenges SET verified_at = NULL'),
    ('step-up-stale-challenge', 'UPDATE auth.mfa_challenges SET verified_at = pg_catalog.clock_timestamp() - interval ''61 seconds'''),
    ('step-up-future-challenge', 'UPDATE auth.mfa_challenges SET verified_at = pg_catalog.clock_timestamp() + interval ''1 hour'''),
    ('step-up-infinite-challenge', 'UPDATE auth.mfa_challenges SET verified_at = ''infinity'''),
    ('step-up-wrong-challenge-factor', 'UPDATE auth.mfa_challenges SET factor_id = ''10000000-0000-4000-8000-000000000002''')
  ) AS cases(label, setup) LOOP
    PERFORM stratum_test_lab.staff_denied(check_case.label,
      'SELECT stratum_test_lab.staff_prepare_challenge(); ' || check_case.setup,
      'SELECT app_private.record_staff_step_up(repeat(''b'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'',''security'',''70000000-0000-4000-8000-000000000001'',''10000000-0000-4000-8000-000000000001'')');
  END LOOP;
END;
$challenge_denials$;
SELECT stratum_test_lab.staff_denied('step-up-wrong-session-bound-factor',
  'SELECT stratum_test_lab.staff_prepare_challenge()',
  'SELECT app_private.record_staff_step_up(repeat(''b'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'',''security'',''70000000-0000-4000-8000-000000000001'',''10000000-0000-4000-8000-000000000002'')');
SELECT stratum_test_lab.staff_denied('step-up-ordinary-operation-not-eligible',
  'SELECT stratum_test_lab.staff_prepare_challenge()',
  'SELECT app_private.record_staff_step_up(repeat(''b'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''sessions.list'',''00000000-0000-4000-8000-000000000001'',''security'',''70000000-0000-4000-8000-000000000001'',''10000000-0000-4000-8000-000000000001'')');
SELECT stratum_test_lab.staff_denied('step-up-required-audit-atomicity', $setup$
  SELECT stratum_test_lab.staff_prepare_challenge();
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_step_up
    CHECK (operation <> 'sessions.step_up') NOT VALID;
$setup$, 'SELECT app_private.record_staff_step_up(repeat(''b'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'',''security'',''70000000-0000-4000-8000-000000000001'',''10000000-0000-4000-8000-000000000001'')', '23514');
SELECT stratum_test_lab.staff_case('step-up-replay-exact-binding-and-consumption', $sql$
DO $case$
DECLARE
  target uuid := stratum_test_lab.staff_session_id('owner-other');
  expiry timestamptz;
BEGIN
  expiry := stratum_test_lab.staff_step_up('sessions.revoke',target::text);
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_mfa_verifications AS v
    JOIN app_private.step_up_grants AS g ON g.challenge_id = v.challenge_id
    JOIN auth.mfa_challenges AS c ON c.id = v.challenge_id
    WHERE v.challenge_id = '70000000-0000-4000-8000-000000000001'::uuid
      AND v.session_digest = repeat('b',64) AND v.user_id = '00000000-0000-4000-8000-000000000001'::uuid
      AND v.auth_session_id = '20000000-0000-4000-8000-000000000001'::uuid
      AND v.factor_id = '10000000-0000-4000-8000-000000000001'::uuid
      AND v.operation = 'sessions.revoke' AND v.target_key = target::text
      AND v.verified_at = c.verified_at AND v.expires_at = c.verified_at + interval '5 minutes'
      AND v.expires_at = expiry AND g.verified_at = v.verified_at AND g.expires_at = v.expires_at
      AND g.consumed_at IS NULL AND g.revoked_at IS NULL), 'exact challenge evidence and actual-verification expiry');
  PERFORM stratum_test_lab.staff_expect_sqlstate('challenge-cannot-be-recorded-twice', pg_catalog.format(
    'SELECT stratum_test_lab.staff_step_up(''sessions.revoke'',%L)', target::text), '23505');
  PERFORM stratum_test_lab.staff_expect_sqlstate('step-up-does-not-authorize-another-operation',
    'SELECT stratum_test_lab.staff_begin(''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'')');
  PERFORM stratum_test_lab.staff_expect_sqlstate('step-up-does-not-authorize-another-target', pg_catalog.format(
    'SELECT stratum_test_lab.staff_begin(''sessions.revoke'',%L)', stratum_test_lab.staff_session_id('owner-current')::text));
  PERFORM stratum_test_lab.staff_expect_sqlstate('step-up-does-not-authorize-another-handle', pg_catalog.format(
    'SELECT stratum_test_lab.staff_begin(''sessions.revoke'',%L,''owner-other'')', target::text));
  PERFORM stratum_test_lab.staff_begin('sessions.revoke',target::text);
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.operation_contexts AS c
    JOIN app_private.step_up_grants AS g ON g.challenge_id = c.challenge_id
      AND g.session_digest = c.session_digest AND g.operation = c.operation AND g.target_key = c.target_key
    WHERE c.challenge_id = '70000000-0000-4000-8000-000000000001'::uuid AND g.consumed_at = c.created_at), 'binder consumes one exact grant');
  PERFORM app_private.staff_revoke_session(target);
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_mfa_verifications
    WHERE challenge_id = '70000000-0000-4000-8000-000000000001'::uuid), 'replay evidence retained after action');
END;
$case$;
$sql$);
DO $grant_denials$
DECLARE check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('step-up-grant-revoked', 'UPDATE app_private.step_up_grants SET revoked_at = pg_catalog.clock_timestamp()'),
    ('step-up-grant-already-consumed', 'UPDATE app_private.step_up_grants SET consumed_at = pg_catalog.clock_timestamp()'),
    ('step-up-grant-missing-challenge', 'UPDATE app_private.step_up_grants SET challenge_id = NULL'),
    ('step-up-evidence-wrong-user', 'UPDATE app_private.staff_mfa_verifications SET user_id = ''00000000-0000-4000-8000-000000000002'''),
    ('step-up-evidence-wrong-session', 'UPDATE app_private.staff_mfa_verifications SET auth_session_id = ''20000000-0000-4000-8000-000000000101'''),
    ('step-up-evidence-wrong-factor', 'UPDATE app_private.staff_mfa_verifications SET factor_id = ''10000000-0000-4000-8000-000000000002'''),
    ('step-up-evidence-wrong-digest', 'UPDATE app_private.staff_mfa_verifications SET session_digest = repeat(''c'',64)'),
    ('step-up-evidence-wrong-operation', 'UPDATE app_private.staff_mfa_verifications SET operation = ''sessions.revoke'''),
    ('step-up-evidence-wrong-target', 'UPDATE app_private.staff_mfa_verifications SET target_key = ''00000000-0000-4000-8000-000000000002'''),
    ('step-up-evidence-time-mismatch', 'UPDATE app_private.staff_mfa_verifications SET expires_at = expires_at - interval ''1 second'''),
    ('step-up-grant-expired', 'UPDATE app_private.step_up_grants SET verified_at = pg_catalog.transaction_timestamp() - interval ''6 minutes'', expires_at = pg_catalog.transaction_timestamp() - interval ''1 minute''; UPDATE app_private.staff_mfa_verifications SET verified_at = pg_catalog.transaction_timestamp() - interval ''6 minutes'', expires_at = pg_catalog.transaction_timestamp() - interval ''1 minute''')
  ) AS cases(label, setup) LOOP
    PERFORM stratum_test_lab.staff_denied(check_case.label,
      'SELECT stratum_test_lab.staff_step_up(''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001''); ' || check_case.setup,
      'SELECT stratum_test_lab.staff_begin(''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'')');
  END LOOP;
END;
$grant_denials$;
SELECT stratum_test_lab.staff_denied('consumed-grant-context-rechecks-revocation', $setup$
  SELECT stratum_test_lab.staff_step_up('sessions.revoke_all','00000000-0000-4000-8000-000000000001');
  SELECT stratum_test_lab.staff_begin('sessions.revoke_all','00000000-0000-4000-8000-000000000001');
  UPDATE app_private.step_up_grants SET revoked_at = pg_catalog.clock_timestamp();
$setup$, 'SELECT app_private.require_staff_context()');
SELECT stratum_test_lab.staff_denied('consumed-grant-context-rechecks-challenge', $setup$
  SELECT stratum_test_lab.staff_step_up('sessions.revoke_all','00000000-0000-4000-8000-000000000001');
  SELECT stratum_test_lab.staff_begin('sessions.revoke_all','00000000-0000-4000-8000-000000000001');
  UPDATE app_private.operation_contexts SET challenge_id = NULL;
$setup$, 'SELECT app_private.require_staff_context()');
SELECT stratum_test_lab.staff_case('fresh-challenge-replaces-grant-not-replay-history', $sql$
DO $case$
DECLARE first_evidence jsonb;
BEGIN
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all','00000000-0000-4000-8000-000000000001');
  SELECT pg_catalog.to_jsonb(v) INTO first_evidence FROM app_private.staff_mfa_verifications AS v
    WHERE v.challenge_id = '70000000-0000-4000-8000-000000000001'::uuid;
  UPDATE app_private.step_up_grants SET consumed_at = pg_catalog.clock_timestamp(), revoked_at = pg_catalog.clock_timestamp();
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all','00000000-0000-4000-8000-000000000001',
    'owner-current','70000000-0000-4000-8000-000000000002');
  PERFORM stratum_test_lab.assert_true((SELECT pg_catalog.to_jsonb(v) = first_evidence FROM app_private.staff_mfa_verifications AS v
    WHERE v.challenge_id = '70000000-0000-4000-8000-000000000001'::uuid), 'old replay evidence immutable under replacement');
  PERFORM stratum_test_lab.assert_true((SELECT count(*) = 2 FROM app_private.staff_mfa_verifications), 'both challenges retained');
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.step_up_grants AS g
    WHERE g.challenge_id = '70000000-0000-4000-8000-000000000002'::uuid AND g.consumed_at IS NULL AND g.revoked_at IS NULL), 'new exact grant reset');
END;
$case$;
$sql$);
COMMIT;
