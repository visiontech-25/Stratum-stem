-- SYNTHETIC STAFF TRANSACTION CAMPAIGN ONLY. NEVER APPLY TO A HOSTED DATABASE.
-- A separate --cases input for the application-owned disposable SQL harness;
-- select it explicitly with --campaign staff. Do NOT append it to --sql inputs.
-- The runner owns actual BEGIN/COMMIT/ROLLBACK and verified case connections.
-- Staff branch: 0000_auth_fixture, permissions/0001_roles, migrations 0001..0004,
-- bootstrap/0001_establish_owner, 0001_owner_seed, 0004_staff_seed, then the
-- independent 0005/0006 nested assertions. The owner-only branch stays unchanged.
-- Source authored locally; NOT RUN. Fictitious identities, handles and challenges
-- prove no hosted Auth schema, stable original issuance, signed MFA, TLS or process
-- isolation. Guarded operator writes below are LAB infrastructure, never runtime
-- dispatch/grants, a real recovery workflow, or a model of refreshing JWT issuance.
-- The runner observes BOTH pg_blocking_pids and the exact ungranted advisory lock
-- before changing fixture state or releasing the holder. No timing sleep is proof.

-- harness: snapshot
SELECT stratum_test_lab.staff_guard(), stratum_test_lab.staff_snapshot() AS state;

-- harness: fixture-state
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM stratum_test_lab.assert_true(
    (SELECT count(*) = 1 FROM app_private.permanent_owner)
    AND (SELECT count(*) = 1 FROM app_private.profiles WHERE role = 'superuser')
    AND EXISTS (SELECT 1 FROM app_private.permanent_owner AS o
      JOIN app_private.profiles AS p ON p.id = o.owner_id
      WHERE o.owner_id = '00000000-0000-4000-8000-000000000001'::uuid
        AND p.is_active AND p.membership_kind = 'cofounder' AND p.role = 'superuser')
    AND EXISTS (SELECT 1 FROM app_private.bootstrap_state WHERE singleton AND closed)
    AND (SELECT count(*) = 4 FROM stratum_test_lab.staff_fixture_sessions)
    AND NOT EXISTS (SELECT 1 FROM app_private.operation_contexts)
    AND NOT EXISTS (SELECT 1 FROM app_private.staff_operation_receipts)
    AND NOT EXISTS (SELECT 1 FROM app_private.staff_mfa_verifications)
    AND NOT EXISTS (SELECT 1 FROM app_private.staff_auth_session_revocations)
    AND NOT EXISTS (SELECT 1 FROM app_private.staff_identity_revocations),
    'fresh-separate-staff-transaction-branch');
END;
$case$;

-- harness: backend
SELECT stratum_test_lab.staff_guard(), pg_catalog.pg_backend_pid() AS pid;

-- harness: transaction
SELECT stratum_test_lab.staff_guard(), pg_catalog.pg_current_xact_id()::text AS id;

-- harness: backend-state
SELECT stratum_test_lab.staff_guard(),
  (SELECT pg_catalog.to_jsonb(r) FROM app_private.staff_operation_receipts AS r
    WHERE r.backend_pid = $1::integer) AS receipt,
  (SELECT pg_catalog.to_jsonb(c) FROM app_private.operation_contexts AS c
    WHERE c.backend_pid = $1::integer) AS context,
  (SELECT count(*)::integer FROM app_private.operation_contexts AS c
    WHERE c.backend_pid = $1::integer) AS context_count,
  (SELECT pg_catalog.isfinite(r.created_at) AND r.consumed_at IS NOT NULL
      AND pg_catalog.isfinite(r.consumed_at) AND r.consumed_at >= r.created_at
      AND r.finished_at IS NOT NULL AND pg_catalog.isfinite(r.finished_at)
      AND r.finished_at >= r.consumed_at
    FROM app_private.staff_operation_receipts AS r WHERE r.backend_pid = $1::integer) AS finished_valid;

-- harness: server-time
SELECT stratum_test_lab.staff_guard(), pg_catalog.clock_timestamp()::text AS observed_at;

-- harness: receipt-after-wait
SELECT stratum_test_lab.staff_guard(), EXISTS (
  SELECT 1 FROM app_private.staff_operation_receipts AS r
    WHERE r.backend_pid = $1::integer AND r.created_at >= $2::timestamptz
      AND r.consumed_at >= r.created_at AND r.finished_at >= r.consumed_at
) AS sampled_after_wait;

-- harness: blocked-by
SELECT stratum_test_lab.staff_guard(),
  $2::integer = ANY(pg_catalog.pg_blocking_pids($1::integer))
  AND EXISTS (SELECT 1 FROM pg_catalog.pg_locks AS l
    WHERE l.pid = $1::integer AND l.locktype = 'advisory' AND NOT l.granted
      AND l.classid = 1937011316::oid AND l.objid = 1::oid AND l.objsubid = 2) AS blocked;

-- harness: lock
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
END;
$case$;

-- harness: bind-list
SELECT stratum_test_lab.staff_begin('sessions.list', '00000000-0000-4000-8000-000000000001');

-- harness: bind-other-list
SELECT stratum_test_lab.staff_begin('sessions.list', '00000000-0000-4000-8000-000000000001', 'owner-other');

-- harness: consume-list
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  -- Deliberately omit both handler and finish to exercise actual COMMIT rejection.
  PERFORM app_private.consume_staff_operation('sessions.list', 'security');
END;
$case$;

-- harness: list
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.staff_list_sessions();
  -- The fixed handler consumes AND finishes. The BFF must not finish it twice.
END;
$case$;

-- harness: require-context
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.require_staff_context();
END;
$case$;

-- harness: finish
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.finish_staff_operation();
END;
$case$;

-- harness: force-constraints
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  SET CONSTRAINTS ALL IMMEDIATE;
END;
$case$;

-- harness: prior-transaction-context
DO $case$
DECLARE
  prior_receipt app_private.staff_operation_receipts;
  fixture stratum_test_lab.staff_fixture_sessions;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  SELECT r.* INTO prior_receipt FROM app_private.staff_operation_receipts AS r
    WHERE r.backend_pid = pg_catalog.pg_backend_pid() AND r.finished_at IS NOT NULL;
  IF NOT FOUND OR prior_receipt.transaction_id = pg_catalog.pg_current_xact_id()::text::bigint THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'A spent prior-transaction lab receipt is required';
  END IF;
  SELECT s.* INTO fixture FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = 'owner-current';
  -- Operator-only forgery preserves the FK but uses the OLD transaction. Neither
  -- this row nor its finished receipt may authorize the current transaction.
  INSERT INTO app_private.operation_contexts
    (transaction_id, backend_pid, session_digest, user_id, operation, target_key,
      purpose, challenge_id, correlation_id, created_at)
    VALUES (prior_receipt.transaction_id, prior_receipt.backend_pid, fixture.handle_digest,
      fixture.user_id, 'sessions.list', fixture.user_id::text, 'security', NULL,
      '60000000-0000-4000-8000-000000000001', prior_receipt.created_at);
END;
$case$;

-- harness: bind-logout
SELECT stratum_test_lab.staff_begin('sessions.logout', '00000000-0000-4000-8000-000000000001');

-- harness: logout
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.staff_logout();
END;
$case$;

-- harness: prepare-revoke
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all', '00000000-0000-4000-8000-000000000001',
    'owner-other', '70000000-0000-4000-8000-000000000002');
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all', '00000000-0000-4000-8000-000000000002',
    'cofounder-current', '70000000-0000-4000-8000-000000000003');
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke', stratum_test_lab.staff_session_id('owner-other')::text);
END;
$case$;

-- harness: bind-revoke
SELECT stratum_test_lab.staff_begin('sessions.revoke', stratum_test_lab.staff_session_id('owner-other')::text);

-- harness: revoke
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.staff_revoke_session(stratum_test_lab.staff_session_id('owner-other'));
END;
$case$;

-- harness: prepare-all
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all', '00000000-0000-4000-8000-000000000001',
    'owner-other', '70000000-0000-4000-8000-000000000002');
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all', '00000000-0000-4000-8000-000000000002',
    'cofounder-current', '70000000-0000-4000-8000-000000000003');
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all', '00000000-0000-4000-8000-000000000001');
END;
$case$;

-- harness: bind-all
SELECT stratum_test_lab.staff_begin('sessions.revoke_all', '00000000-0000-4000-8000-000000000001');

-- harness: revoke-all
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.staff_revoke_all_sessions();
END;
$case$;

-- harness: prepare-challenge
SELECT stratum_test_lab.staff_prepare_challenge();

-- harness: record-step-up
DO $case$
DECLARE
  fixture stratum_test_lab.staff_fixture_sessions;
  verified_factor uuid;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  SELECT s.* INTO fixture FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = 'owner-current';
  SELECT s.auth_factor_id INTO verified_factor FROM app_private.staff_sessions AS s WHERE s.id = fixture.session_id;
  -- Prepare the fictitious challenge separately. Preparing it inside a competing
  -- recorder would acquire a challenge ROW lock before the authority lock and
  -- would not demonstrate the advisory-lock ordering being tested here.
  PERFORM app_private.record_staff_step_up(fixture.handle_digest, fixture.user_id, fixture.auth_session_id,
    'sessions.revoke', stratum_test_lab.staff_session_id('owner-other')::text, 'security',
    '70000000-0000-4000-8000-000000000001', verified_factor);
END;
$case$;

-- harness: prepare-replacement-challenge
SELECT stratum_test_lab.staff_prepare_challenge('owner-current', '70000000-0000-4000-8000-000000000004');

-- harness: record-replacement-step-up
DO $case$
DECLARE
  fixture stratum_test_lab.staff_fixture_sessions;
  verified_factor uuid;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  SELECT s.* INTO fixture FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = 'owner-current';
  SELECT s.auth_factor_id INTO verified_factor FROM app_private.staff_sessions AS s WHERE s.id = fixture.session_id;
  PERFORM app_private.record_staff_step_up(fixture.handle_digest, fixture.user_id, fixture.auth_session_id,
    'sessions.revoke', stratum_test_lab.staff_session_id('owner-other')::text, 'security',
    '70000000-0000-4000-8000-000000000004', verified_factor);
END;
$case$;

-- harness: admit-first
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.admit_staff_session(repeat('f',64), '00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000102');
END;
$case$;

-- harness: admit-second
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.admit_staff_session(repeat('0',64), '00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000102');
END;
$case$;

-- harness: prepare-cap
DO $case$
DECLARE
  observed_at timestamptz := pg_catalog.clock_timestamp();
  fixture_number integer;
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  FOR fixture_number IN 201..209 LOOP
    INSERT INTO auth.sessions (id, user_id, aal, factor_id, not_after, created_at)
      VALUES (('20000000-0000-4000-8000-' || pg_catalog.lpad(fixture_number::text,12,'0'))::uuid,
        '00000000-0000-4000-8000-000000000001', 'aal2', '10000000-0000-4000-8000-000000000001',
        observed_at + interval '1 hour', observed_at - interval '5 minutes');
    IF fixture_number <= 207 THEN
      PERFORM app_private.admit_staff_session(pg_catalog.lpad(pg_catalog.to_hex(fixture_number),64,'0'),
        '00000000-0000-4000-8000-000000000001',
        ('20000000-0000-4000-8000-' || pg_catalog.lpad(fixture_number::text,12,'0'))::uuid);
    END IF;
  END LOOP;
  PERFORM stratum_test_lab.assert_true((SELECT count(*) = 9 FROM app_private.staff_sessions AS s
    WHERE s.user_id = '00000000-0000-4000-8000-000000000001'::uuid AND s.revoked_at IS NULL
      AND s.absolute_expires_at > pg_catalog.clock_timestamp()
      AND s.last_seen_at > pg_catalog.clock_timestamp() - interval '30 minutes'), 'nine-admitted-before-cap-race');
END;
$case$;

-- harness: admit-cap-first
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.admit_staff_session(pg_catalog.lpad(pg_catalog.to_hex(208),64,'0'),
    '00000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000208');
END;
$case$;

-- harness: admit-cap-second
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.admit_staff_session(pg_catalog.lpad(pg_catalog.to_hex(209),64,'0'),
    '00000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000209');
END;
$case$;

-- harness: admission-count
SELECT stratum_test_lab.staff_guard(), count(*)::integer AS admitted
  FROM app_private.staff_sessions AS s
  WHERE s.user_id = '00000000-0000-4000-8000-000000000001'::uuid AND s.revoked_at IS NULL
    AND s.absolute_expires_at > pg_catalog.clock_timestamp()
    AND s.last_seen_at > pg_catalog.clock_timestamp() - interval '30 minutes';

-- harness: reject-list-audit
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_transaction
    CHECK (operation <> 'sessions.list') NOT VALID;
END;
$case$;

-- harness: reject-logout-audit
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_transaction
    CHECK (operation <> 'sessions.logout') NOT VALID;
END;
$case$;

-- harness: reject-revoke-audit
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_transaction
    CHECK (operation <> 'sessions.revoke') NOT VALID;
END;
$case$;

-- harness: reject-all-audit
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_transaction
    CHECK (operation <> 'sessions.revoke_all') NOT VALID;
END;
$case$;

-- harness: reject-admit-audit
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_transaction
    CHECK (operation <> 'sessions.admit') NOT VALID;
END;
$case$;

-- harness: reject-step-up-audit
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_transaction
    CHECK (operation <> 'sessions.step_up') NOT VALID;
END;
$case$;

-- harness: expire-auth
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE auth.sessions SET not_after = pg_catalog.clock_timestamp() - interval '1 second'
    WHERE id = '20000000-0000-4000-8000-000000000001'::uuid;
END;
$case$;

-- harness: invalidate-issuance
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE auth.sessions SET created_at = NULL WHERE id = '20000000-0000-4000-8000-000000000001'::uuid;
END;
$case$;

-- harness: expire-private
DO $case$
DECLARE
  observed_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE app_private.staff_sessions SET created_at = observed_at - interval '2 hours',
    last_seen_at = observed_at - interval '1 minute', absolute_expires_at = observed_at - interval '1 second'
    WHERE id = stratum_test_lab.staff_session_id('owner-current');
END;
$case$;

-- harness: idle-private
DO $case$
DECLARE
  observed_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE app_private.staff_sessions SET created_at = observed_at - interval '2 hours',
    last_seen_at = observed_at - interval '31 minutes', absolute_expires_at = observed_at + interval '1 hour'
    WHERE id = stratum_test_lab.staff_session_id('owner-current');
END;
$case$;

-- harness: invalidate-factor
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE auth.mfa_factors SET status = 'unverified' WHERE id = '10000000-0000-4000-8000-000000000001'::uuid;
END;
$case$;

-- harness: expire-grant
DO $case$
DECLARE
  observed_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE app_private.step_up_grants SET verified_at = observed_at - interval '6 minutes',
    expires_at = observed_at - interval '1 minute'
    WHERE session_digest = repeat('b',64) AND operation = 'sessions.revoke'
      AND target_key = stratum_test_lab.staff_session_id('owner-other')::text;
  UPDATE app_private.staff_mfa_verifications SET verified_at = observed_at - interval '6 minutes',
    expires_at = observed_at - interval '1 minute'
    WHERE challenge_id = '70000000-0000-4000-8000-000000000001'::uuid;
END;
$case$;

-- harness: expire-challenge
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE auth.mfa_challenges SET verified_at = pg_catalog.clock_timestamp() - interval '61 seconds'
    WHERE id = '70000000-0000-4000-8000-000000000001'::uuid;
END;
$case$;

-- harness: expire-unadmitted-auth
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE auth.sessions SET not_after = pg_catalog.clock_timestamp() - interval '1 second'
    WHERE id = '20000000-0000-4000-8000-000000000102'::uuid;
END;
$case$;

-- harness: invalidate-unadmitted-issuance
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  UPDATE auth.sessions SET created_at = NULL WHERE id = '20000000-0000-4000-8000-000000000102'::uuid;
END;
$case$;

-- harness: issue-during-wait
DO $case$
DECLARE
  observed_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  -- A new fictitious original issuance while the contender is ALREADY observed
  -- blocked. It must be covered by the later server-observed inclusive fence.
  INSERT INTO auth.sessions (id, user_id, aal, factor_id, not_after, created_at)
    VALUES ('20000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000001',
      'aal2', '10000000-0000-4000-8000-000000000001', observed_at + interval '1 hour', observed_at);
END;
$case$;

-- harness: require-unadmitted-auth
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.require_live_staff_identity('00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000102', '10000000-0000-4000-8000-000000000001');
END;
$case$;

-- harness: require-issued-auth
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.require_live_staff_identity('00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000103', '10000000-0000-4000-8000-000000000001');
END;
$case$;

-- harness: admit-issued
DO $case$
BEGIN
  PERFORM stratum_test_lab.staff_guard();
  PERFORM app_private.admit_staff_session(repeat('0',64), '00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000103');
END;
$case$;

-- harness: fence-covers-unadmitted
SELECT stratum_test_lab.staff_guard(),
  EXISTS (SELECT 1 FROM app_private.staff_identity_revocations AS r
    WHERE r.user_id = '00000000-0000-4000-8000-000000000001'::uuid
      AND pg_catalog.isfinite(r.auth_sessions_issued_through) AND r.generation = 1
      AND r.reason = 'all_sessions') AS fence_valid,
  (SELECT bool_and(a.created_at <= r.auth_sessions_issued_through)
    FROM auth.sessions AS a JOIN app_private.staff_identity_revocations AS r ON r.user_id = a.user_id
    WHERE a.user_id = '00000000-0000-4000-8000-000000000001'::uuid
      AND a.id IN ('20000000-0000-4000-8000-000000000102'::uuid, '20000000-0000-4000-8000-000000000103'::uuid))
    AS covers_unadmitted,
  NOT EXISTS (SELECT 1 FROM app_private.staff_auth_session_revocations
    WHERE auth_session_id IN ('20000000-0000-4000-8000-000000000102'::uuid, '20000000-0000-4000-8000-000000000103'::uuid))
    AS no_invented_session_denial,
  NOT EXISTS (SELECT 1 FROM app_private.staff_sessions
    WHERE auth_session_id IN ('20000000-0000-4000-8000-000000000102'::uuid, '20000000-0000-4000-8000-000000000103'::uuid))
    AS no_invented_handle;
