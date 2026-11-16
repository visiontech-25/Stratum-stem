-- SYNTHETIC FIXED STAFF-SESSION ASSERTIONS ONLY. NEVER APPLY TO A HOSTED DATABASE.
-- Separate staff branch after tests/0004_staff_seed.sql. The pre-grant and
-- no-context baseline remains in 0005_staff_authorization_assertions.sql.
-- Source authored locally; NOT RUN. Nested rollback/early constraint checks are
-- not real outer-COMMIT, concurrency, hosted Auth, refresh or signed-MFA evidence.
-- The separate tests/0007_staff_transactions.sql campaign source is authored;
-- actual outer-COMMIT/concurrency execution remains NOT RUN.
-- Direct fixture writes and internal-writer calls below are guarded operator-only
-- lab infrastructure, not runtime grants, a recovery API or a dispatch pattern.
BEGIN;
SELECT stratum_test_lab.staff_guard();

-- A legitimately bound operation cannot dispatch another fixed handler. A
-- lab-tampered purpose must fail live context validation before any consumption.
DO $dispatch$
DECLARE
  bound record;
  handler record;
  setup_sql text;
BEGIN
  FOR bound IN SELECT * FROM (VALUES
    ('list', 'sessions.list', '00000000-0000-4000-8000-000000000001', false),
    ('logout', 'sessions.logout', '00000000-0000-4000-8000-000000000001', false),
    ('single', 'sessions.revoke', stratum_test_lab.staff_session_id('owner-other')::text, true),
    ('all', 'sessions.revoke_all', '00000000-0000-4000-8000-000000000001', true)
  ) AS operations(label, operation, target_key, needs_step_up) LOOP
    setup_sql := CASE WHEN bound.needs_step_up THEN pg_catalog.format(
      'SELECT stratum_test_lab.staff_step_up(%L,%L); ', bound.operation, bound.target_key) ELSE '' END
      || pg_catalog.format('SELECT stratum_test_lab.staff_begin(%L,%L); ', bound.operation, bound.target_key);
    FOR handler IN SELECT * FROM (VALUES
      ('list', 'SELECT app_private.staff_list_sessions()'),
      ('logout', 'SELECT app_private.staff_logout()'),
      ('single', 'SELECT app_private.staff_revoke_session(stratum_test_lab.staff_session_id(''owner-other''))'),
      ('all', 'SELECT app_private.staff_revoke_all_sessions()')
    ) AS handlers(label, invocation) LOOP
      IF handler.label <> bound.label THEN
        PERFORM stratum_test_lab.staff_denied('fixed-' || bound.label || '-cannot-dispatch-' || handler.label,
          setup_sql, handler.invocation);
      ELSE
        PERFORM stratum_test_lab.staff_denied('fixed-' || bound.label || '-rejects-tampered-purpose',
          setup_sql || 'UPDATE app_private.operation_contexts SET purpose = ''own_profile'';', handler.invocation);
      END IF;
    END LOOP;
  END LOOP;
END;
$dispatch$;

DO $targets$
DECLARE
  check_case record;
  setup_sql text := pg_catalog.format(
    'SELECT stratum_test_lab.staff_step_up(''sessions.revoke'',%L); SELECT stratum_test_lab.staff_begin(''sessions.revoke'',%L);',
    stratum_test_lab.staff_session_id('owner-other')::text, stratum_test_lab.staff_session_id('owner-other')::text);
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('fixed-revoke-null-argument', 'SELECT app_private.staff_revoke_session(NULL)'),
    ('fixed-revoke-different-owned-argument', 'SELECT app_private.staff_revoke_session(stratum_test_lab.staff_session_id(''owner-current''))'),
    ('fixed-revoke-other-founder-argument', 'SELECT app_private.staff_revoke_session(stratum_test_lab.staff_session_id(''cofounder-current''))'),
    ('fixed-revoke-other-staff-argument', 'SELECT app_private.staff_revoke_session(stratum_test_lab.staff_session_id(''staff-current''))'),
    ('fixed-revoke-nonexistent-argument', 'SELECT app_private.staff_revoke_session(''80000000-0000-4000-8000-000000000001''::uuid)'),
    ('fixed-revoke-rechecks-persisted-ownership',
      'UPDATE app_private.staff_sessions SET user_id = ''00000000-0000-4000-8000-000000000002''::uuid WHERE id = stratum_test_lab.staff_session_id(''owner-other''); SELECT app_private.staff_revoke_session(stratum_test_lab.staff_session_id(''owner-other''))')
  ) AS cases(label, invocation) LOOP
    PERFORM stratum_test_lab.staff_denied(check_case.label, setup_sql, check_case.invocation);
  END LOOP;
END;
$targets$;

-- Exact keys are an allowlist, not merely a blacklist of currently known secret
-- fields. Compare timestamps and IDs to owned private rows, not raw Auth rows.
DO $projections$
DECLARE
  fixture_name text;
BEGIN
  FOREACH fixture_name IN ARRAY ARRAY['owner-current','cofounder-current','staff-current'] LOOP
    PERFORM stratum_test_lab.staff_case('fixed-list-projection-' || fixture_name, pg_catalog.format($sql$
DO $case$
DECLARE
  fixture stratum_test_lab.staff_fixture_sessions;
  context app_private.operation_contexts;
  before_state jsonb;
  after_state jsonb;
  projection jsonb;
  expected_ids jsonb;
  actual_ids jsonb;
  correlation uuid := '60000000-0000-4000-8000-000000000010'::uuid;
BEGIN
  SELECT s.* INTO fixture FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = %L;
  before_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.staff_begin('sessions.list', fixture.user_id::text, fixture.fixture_name, 'security', correlation);
  context := app_private.require_staff_context();
  projection := app_private.staff_list_sessions();
  after_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.assert_true(ARRAY(SELECT k.key FROM pg_catalog.jsonb_object_keys(projection) AS k(key)
    ORDER BY k.key COLLATE "C") = ARRAY['current_session_id','more_available','sessions'], 'exact list envelope');
  PERFORM stratum_test_lab.assert_true(projection->'current_session_id' = pg_catalog.to_jsonb(fixture.session_id)
    AND projection->'more_available' = 'false'::jsonb
    AND pg_catalog.jsonb_typeof(projection->'sessions') = 'array'
    AND pg_catalog.jsonb_array_length(projection->'sessions') = (SELECT count(*) FROM app_private.staff_sessions AS s
      WHERE s.user_id = fixture.user_id), 'complete small owned history and current marker');
  PERFORM stratum_test_lab.assert_true((SELECT pg_catalog.bool_and(
    ARRAY(SELECT k.key FROM pg_catalog.jsonb_object_keys(r.value) AS k(key) ORDER BY k.key COLLATE "C")
      = ARRAY['absolute_expires_at','created_at','id','is_current','last_seen_at','revoked_at','state']
    AND EXISTS (SELECT 1 FROM app_private.staff_sessions AS s WHERE s.user_id = fixture.user_id
      AND r.value->'id' = pg_catalog.to_jsonb(s.id)
      AND r.value->'created_at' = pg_catalog.to_jsonb(s.created_at)
      AND r.value->'last_seen_at' = pg_catalog.to_jsonb(s.last_seen_at)
      AND r.value->'absolute_expires_at' = pg_catalog.to_jsonb(s.absolute_expires_at)
      AND r.value->'revoked_at' = coalesce(pg_catalog.to_jsonb(s.revoked_at), 'null'::jsonb)
      AND r.value->'is_current' = pg_catalog.to_jsonb(s.id = fixture.session_id)
      AND r.value->>'state' = CASE WHEN s.revoked_at IS NOT NULL THEN 'revoked' ELSE 'active' END))
    FROM pg_catalog.jsonb_array_elements(projection->'sessions') AS r(value)), 'exact safe owned rows and seeded states');
  SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s.id) ORDER BY s.created_at DESC, s.id DESC) INTO expected_ids
    FROM app_private.staff_sessions AS s WHERE s.user_id = fixture.user_id;
  SELECT pg_catalog.jsonb_agg(r.value->'id' ORDER BY r.position) INTO actual_ids
    FROM pg_catalog.jsonb_array_elements(projection->'sessions') WITH ORDINALITY AS r(value, position);
  PERFORM stratum_test_lab.assert_true(actual_ids = expected_ids, 'newest-first deterministic private-ID ordering');
  PERFORM stratum_test_lab.assert_true((SELECT count(*) = 1 FROM pg_catalog.jsonb_array_elements(projection->'sessions') AS r(value)
    WHERE r.value->'is_current' = 'true'::jsonb), 'one current row in complete history');
  PERFORM stratum_test_lab.assert_true(after_state - ARRAY['sessions','audit','staff_receipts']
    = before_state - ARRAY['sessions','audit','staff_receipts'], 'list preserves identity membership history grants and denials');
  PERFORM stratum_test_lab.assert_true(pg_catalog.jsonb_array_length(after_state->'sessions')
    = pg_catalog.jsonb_array_length(before_state->'sessions') AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(before_state->'sessions') AS b(value) WHERE NOT EXISTS (
        SELECT 1 FROM app_private.staff_sessions AS s WHERE s.handle_digest = b.value->>'handle_digest'
          AND CASE WHEN s.id = fixture.session_id THEN pg_catalog.to_jsonb(s) - 'last_seen_at' = b.value - 'last_seen_at'
            AND s.last_seen_at = context.created_at ELSE pg_catalog.to_jsonb(s) = b.value END)), 'only bound-session activity changes');
  PERFORM stratum_test_lab.assert_true(pg_catalog.jsonb_array_length(after_state->'audit')
    = pg_catalog.jsonb_array_length(before_state->'audit') + 1
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(before_state->'audit') AS b(value)
      WHERE NOT EXISTS (SELECT 1 FROM app_private.audit_events AS a WHERE pg_catalog.to_jsonb(a) = b.value))
    AND (SELECT count(*) = 1 FROM app_private.audit_events AS a WHERE a.actor_id = fixture.user_id
      AND a.operation = 'sessions.list' AND a.target_id = fixture.user_id AND a.outcome = 'committed'
      AND a.correlation_id = correlation AND a.safe_details = '{}'::jsonb
      AND a.recorded_at >= context.created_at AND a.recorded_at <= pg_catalog.clock_timestamp()), 'one exact safe list audit preserves prior events');
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (SELECT 1 FROM app_private.operation_contexts)
    AND EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r WHERE r.transaction_id = context.transaction_id
      AND r.backend_pid = context.backend_pid AND r.created_at = context.created_at
      AND r.consumed_at >= r.created_at AND r.finished_at >= r.consumed_at), 'fixed list finishes and retains spent receipt');
  PERFORM stratum_test_lab.staff_expect_sqlstate('fixed-list-no-context-after-success', 'SELECT app_private.verified_staff_id()');
  PERFORM stratum_test_lab.staff_expect_sqlstate('fixed-list-cannot-finish-again', 'SELECT app_private.finish_staff_operation()');
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM stratum_test_lab.staff_expect_sqlstate('fixed-list-spent-receipt-survives-early-constraints', pg_catalog.format(
    'SELECT stratum_test_lab.staff_begin(''sessions.list'',%%L,%%L)', fixture.user_id::text, fixture.fixture_name));
END;
$case$;
$sql$, fixture_name));
  END LOOP;
END;
$projections$;

-- Mutate only the non-current owner handle. Factor faults use a distinct lab
-- factor, so the actor's verified current factor is not inadvertently disabled.
-- Backdated creation keeps expiry within the native eight-hour lifetime bound.
DO $states$
DECLARE
  check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('revoked-private-precedes-expiry', 'revoked',
      'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() - interval ''2 hours'', last_seen_at = pg_catalog.clock_timestamp() - interval ''1 hour'', absolute_expires_at = pg_catalog.clock_timestamp() - interval ''1 minute'', revoked_at = pg_catalog.clock_timestamp() WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('revoked-auth-ledger', 'revoked',
      'INSERT INTO app_private.staff_auth_session_revocations (user_id,auth_session_id,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000101'',''single_session'',''60000000-0000-4000-8000-000000000020'');'),
    ('revoked-inclusive-identity-fence', 'revoked',
      'UPDATE auth.sessions SET created_at = pg_catalog.clock_timestamp() WHERE id = ''20000000-0000-4000-8000-000000000001''::uuid; INSERT INTO app_private.staff_identity_revocations (user_id,auth_sessions_issued_through,reason,correlation_id) SELECT user_id,created_at,''all_sessions'',''60000000-0000-4000-8000-000000000020'' FROM auth.sessions WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('expired-private', 'expired',
      'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() - interval ''2 hours'', last_seen_at = pg_catalog.clock_timestamp() - interval ''1 minute'', absolute_expires_at = pg_catalog.clock_timestamp() - interval ''1 minute'' WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('expired-auth', 'expired',
      'UPDATE auth.sessions SET not_after = pg_catalog.clock_timestamp() - interval ''1 second'' WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('expiry-precedes-unavailable-and-inactive', 'expired',
      'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() - interval ''2 hours'', last_seen_at = pg_catalog.clock_timestamp() - interval ''1 hour'', absolute_expires_at = pg_catalog.clock_timestamp() + interval ''1 hour'', auth_factor_id = NULL WHERE id = stratum_test_lab.staff_session_id(''owner-other''); UPDATE auth.sessions SET not_after = pg_catalog.clock_timestamp() - interval ''1 second'' WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-missing-auth', 'unavailable',
      'DELETE FROM auth.sessions WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-unbound-handle', 'unavailable',
      'UPDATE app_private.staff_sessions SET auth_factor_id = NULL WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('unavailable-private-aal', 'unavailable',
      'UPDATE app_private.staff_sessions SET aal2 = false WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('unavailable-auth-aal', 'unavailable',
      'UPDATE auth.sessions SET aal = ''aal1'' WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-factor-mismatch', 'unavailable',
      'UPDATE auth.sessions SET factor_id = ''10000000-0000-4000-8000-000000000002''::uuid WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-unverified-factor', 'unavailable',
      'INSERT INTO auth.mfa_factors (id,user_id,factor_type,status) VALUES (''10000000-0000-4000-8000-000000000101'',''00000000-0000-4000-8000-000000000001'',''totp'',''unverified''); UPDATE auth.sessions SET factor_id = ''10000000-0000-4000-8000-000000000101''::uuid WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid; UPDATE app_private.staff_sessions SET auth_factor_id = ''10000000-0000-4000-8000-000000000101''::uuid WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('unavailable-nontotp-factor', 'unavailable',
      'INSERT INTO auth.mfa_factors (id,user_id,factor_type,status) VALUES (''10000000-0000-4000-8000-000000000101'',''00000000-0000-4000-8000-000000000001'',''phone'',''verified''); UPDATE auth.sessions SET factor_id = ''10000000-0000-4000-8000-000000000101''::uuid WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid; UPDATE app_private.staff_sessions SET auth_factor_id = ''10000000-0000-4000-8000-000000000101''::uuid WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('unavailable-missing-factor', 'unavailable',
      'UPDATE auth.sessions SET factor_id = ''10000000-0000-4000-8000-000000000101''::uuid WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid; UPDATE app_private.staff_sessions SET auth_factor_id = ''10000000-0000-4000-8000-000000000101''::uuid WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('unavailable-missing-original-time', 'unavailable',
      'UPDATE auth.sessions SET created_at = NULL WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-positive-infinite-original-time', 'unavailable',
      'UPDATE auth.sessions SET created_at = ''infinity''::timestamptz WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-negative-infinite-original-time', 'unavailable',
      'UPDATE auth.sessions SET created_at = ''-infinity''::timestamptz WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-future-original-time', 'unavailable',
      'UPDATE auth.sessions SET created_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('unavailable-future-private-time', 'unavailable',
      'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() + interval ''1 hour'', last_seen_at = pg_catalog.clock_timestamp() + interval ''1 hour'', absolute_expires_at = pg_catalog.clock_timestamp() + interval ''2 hours'' WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('unavailable-future-activity', 'unavailable',
      'UPDATE app_private.staff_sessions SET last_seen_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('unavailable-precedes-inactive', 'unavailable',
      'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() - interval ''2 hours'', last_seen_at = pg_catalog.clock_timestamp() - interval ''1 hour'', absolute_expires_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = stratum_test_lab.staff_session_id(''owner-other''); DELETE FROM auth.sessions WHERE id = ''20000000-0000-4000-8000-000000000101''::uuid;'),
    ('inactive-inclusive-thirty-minute-bound', 'inactive',
      'UPDATE app_private.staff_sessions SET created_at = pg_catalog.clock_timestamp() - interval ''2 hours'', last_seen_at = pg_catalog.clock_timestamp() - interval ''30 minutes'', absolute_expires_at = pg_catalog.clock_timestamp() + interval ''1 hour'' WHERE id = stratum_test_lab.staff_session_id(''owner-other'');'),
    ('active-verified-other-handle', 'active', '')
  ) AS cases(label, expected_state, setup_sql) LOOP
    PERFORM stratum_test_lab.staff_case('fixed-list-state-' || check_case.label, pg_catalog.format($sql$
DO $case$
DECLARE
  projection jsonb;
  before_state jsonb;
  actual_state text;
BEGIN
  %s
  before_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000001');
  projection := app_private.staff_list_sessions();
  SELECT r.value->>'state' INTO actual_state FROM pg_catalog.jsonb_array_elements(projection->'sessions') AS r(value)
    WHERE r.value->'id' = pg_catalog.to_jsonb(stratum_test_lab.staff_session_id('owner-other'));
  PERFORM stratum_test_lab.assert_true(actual_state = %L, 'exact other-handle classification');
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(projection->'sessions') AS r(value)
    WHERE r.value->'id' = pg_catalog.to_jsonb(stratum_test_lab.staff_session_id('owner-current'))
      AND r.value->'is_current' = 'true'::jsonb AND r.value->>'state' = 'active'), 'actor remains independently live');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot() - ARRAY['sessions','audit','staff_receipts']
    = before_state - ARRAY['sessions','audit','staff_receipts'], 'classification does not mutate Auth or denial evidence');
END;
$case$;
$sql$, check_case.setup_sql, check_case.expected_state));
  END LOOP;
END;
$states$;

-- Direct lab inserts represent retained revoked history; they are not admissions
-- or a retention policy. Generated private UUIDs are read back, never assumed.
DO $history$
DECLARE
  desired_total integer;
BEGIN
  FOREACH desired_total IN ARRAY ARRAY[50,51,54] LOOP
    PERFORM stratum_test_lab.staff_case('fixed-list-history-bound-' || desired_total::text, pg_catalog.format($sql$
DO $case$
DECLARE
  total integer := %s;
  needed integer;
  observed_at timestamptz := pg_catalog.clock_timestamp();
  projection jsonb;
  expected_ids jsonb;
  actual_ids jsonb;
  before_state jsonb;
BEGIN
  SELECT total - count(*)::integer INTO needed FROM app_private.staff_sessions AS s
    WHERE s.user_id = '00000000-0000-4000-8000-000000000001'::uuid;
  PERFORM stratum_test_lab.assert_true(needed > 0, 'history fixture extends seeded rows');
  INSERT INTO app_private.staff_sessions
    (handle_digest,user_id,auth_session_id,aal2,created_at,last_seen_at,absolute_expires_at,revoked_at)
  SELECT pg_catalog.lpad(pg_catalog.to_hex(1000 + n),64,'0'), '00000000-0000-4000-8000-000000000001'::uuid,
    ('20000000-0000-4000-8000-' || pg_catalog.lpad((5000 + n)::text,12,'0'))::uuid, false,
    observed_at - interval '2 hours', observed_at - interval '2 hours', observed_at + interval '1 hour',
    observed_at - interval '1 hour' FROM pg_catalog.generate_series(1,needed) AS series(n);
  before_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000001');
  projection := app_private.staff_list_sessions();
  PERFORM stratum_test_lab.assert_true(pg_catalog.jsonb_array_length(projection->'sessions') = 50
    AND projection->'more_available' = pg_catalog.to_jsonb(total > 50)
    AND (SELECT count(*) = total FROM app_private.staff_sessions AS s
      WHERE s.user_id = '00000000-0000-4000-8000-000000000001'::uuid), 'fixed read bound labels extra history without deletion');
  SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(h.id) ORDER BY h.created_at DESC,h.id DESC) INTO expected_ids
    FROM (SELECT s.id,s.created_at FROM app_private.staff_sessions AS s
      WHERE s.user_id = '00000000-0000-4000-8000-000000000001'::uuid
      ORDER BY s.created_at DESC,s.id DESC LIMIT 50) AS h;
  SELECT pg_catalog.jsonb_agg(r.value->'id' ORDER BY r.position) INTO actual_ids
    FROM pg_catalog.jsonb_array_elements(projection->'sessions') WITH ORDINALITY AS r(value,position);
  PERFORM stratum_test_lab.assert_true(actual_ids = expected_ids
    AND (SELECT count(DISTINCT r.value->>'id') = 50 FROM pg_catalog.jsonb_array_elements(projection->'sessions') AS r(value)),
    'bounded ordering includes private-ID tie break and no duplicates');
  PERFORM stratum_test_lab.assert_true((SELECT pg_catalog.bool_and(
    ARRAY(SELECT k.key FROM pg_catalog.jsonb_object_keys(r.value) AS k(key) ORDER BY k.key COLLATE "C")
      = ARRAY['absolute_expires_at','created_at','id','is_current','last_seen_at','revoked_at','state'])
    FROM pg_catalog.jsonb_array_elements(projection->'sessions') AS r(value)), 'history still uses exact safe row projection');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot() - ARRAY['sessions','audit','staff_receipts']
    = before_state - ARRAY['sessions','audit','staff_receipts'], 'bounded history leaves protected state unchanged');
END;
$case$;
$sql$, desired_total));
  END LOOP;
END;
$history$;

SELECT stratum_test_lab.staff_case('fixed-list-current-marker-outside-history-page', $sql$
DO $case$
DECLARE
  observed_at timestamptz := pg_catalog.clock_timestamp();
  projection jsonb;
BEGIN
  UPDATE app_private.staff_sessions SET created_at = observed_at - interval '2 hours',
    last_seen_at = observed_at - interval '1 minute', absolute_expires_at = observed_at + interval '1 hour'
    WHERE id = stratum_test_lab.staff_session_id('owner-current');
  INSERT INTO app_private.staff_sessions
    (handle_digest,user_id,auth_session_id,aal2,created_at,last_seen_at,absolute_expires_at,revoked_at)
  SELECT pg_catalog.lpad(pg_catalog.to_hex(2000 + n),64,'0'), '00000000-0000-4000-8000-000000000001'::uuid,
    ('20000000-0000-4000-8000-' || pg_catalog.lpad((6000 + n)::text,12,'0'))::uuid, false,
    observed_at - interval '1 hour', observed_at - interval '1 hour', observed_at + interval '1 hour',
    observed_at - interval '30 minutes' FROM pg_catalog.generate_series(1,51) AS series(n);
  PERFORM stratum_test_lab.staff_begin('sessions.list','00000000-0000-4000-8000-000000000001');
  projection := app_private.staff_list_sessions();
  PERFORM stratum_test_lab.assert_true(projection->'current_session_id'
    = pg_catalog.to_jsonb(stratum_test_lab.staff_session_id('owner-current'))
    AND projection->'more_available' = 'true'::jsonb AND pg_catalog.jsonb_array_length(projection->'sessions') = 50
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(projection->'sessions') AS r(value)
      WHERE r.value->'is_current' = 'true'::jsonb
        OR r.value->'id' = pg_catalog.to_jsonb(stratum_test_lab.staff_session_id('owner-current'))),
    'envelope identifies current handle honestly even when outside the newest page');
END;
$case$;
$sql$);

-- Self-security operations are available to each active classification. Their
-- fixed targets cannot revoke another identity or erase historical evidence.
DO $revocations$
DECLARE
  check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('logout-owner', 'sessions.logout', 'owner-current', 'owner-current', 'logout'),
    ('logout-founder', 'sessions.logout', 'cofounder-current', 'cofounder-current', 'logout'),
    ('logout-viewer', 'sessions.logout', 'staff-current', 'staff-current', 'logout'),
    ('revoke-other-owned', 'sessions.revoke', 'owner-current', 'owner-other', 'single_session'),
    ('revoke-self-owner', 'sessions.revoke', 'owner-current', 'owner-current', 'single_session'),
    ('revoke-self-founder', 'sessions.revoke', 'cofounder-current', 'cofounder-current', 'single_session'),
    ('revoke-self-viewer', 'sessions.revoke', 'staff-current', 'staff-current', 'single_session'),
    ('revoke-all-owner', 'sessions.revoke_all', 'owner-current', 'owner-current', 'all_sessions'),
    ('revoke-all-founder', 'sessions.revoke_all', 'cofounder-current', 'cofounder-current', 'all_sessions'),
    ('revoke-all-viewer', 'sessions.revoke_all', 'staff-current', 'staff-current', 'all_sessions')
  ) AS cases(label, operation, actor_fixture, target_fixture, reason) LOOP
    PERFORM stratum_test_lab.staff_case('fixed-' || check_case.label, pg_catalog.format($sql$
DO $case$
DECLARE
  case_operation text := %L;
  expected_reason text := %L;
  actor stratum_test_lab.staff_fixture_sessions;
  target stratum_test_lab.staff_fixture_sessions;
  peer stratum_test_lab.staff_fixture_sessions;
  context app_private.operation_contexts;
  before_state jsonb;
  after_state jsonb;
  expected_count integer;
  expected_auth_count integer;
  audit_target uuid;
  expected_target_key text;
  correlation uuid := '60000000-0000-4000-8000-000000000030'::uuid;
  denied_session record;
BEGIN
  SELECT f.* INTO actor FROM stratum_test_lab.staff_fixture_sessions AS f WHERE f.fixture_name = %L;
  SELECT f.* INTO target FROM stratum_test_lab.staff_fixture_sessions AS f WHERE f.fixture_name = %L;
  SELECT f.* INTO peer FROM stratum_test_lab.staff_fixture_sessions AS f
    WHERE f.fixture_name = CASE WHEN actor.fixture_name = 'cofounder-current' THEN 'staff-current' ELSE 'cofounder-current' END;
  expected_target_key := CASE WHEN case_operation = 'sessions.revoke' THEN target.session_id::text ELSE actor.user_id::text END;
  audit_target := CASE WHEN case_operation = 'sessions.revoke_all' THEN actor.user_id ELSE target.session_id END;
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all',actor.user_id::text,actor.fixture_name,
    '70000000-0000-4000-8000-000000000001');
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all',peer.user_id::text,peer.fixture_name,
    '70000000-0000-4000-8000-000000000003');
  IF actor.fixture_name = 'owner-current' AND (case_operation = 'sessions.revoke_all' OR target.fixture_name = 'owner-other') THEN
    PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all',actor.user_id::text,'owner-other',
      '70000000-0000-4000-8000-000000000002');
  END IF;
  IF case_operation = 'sessions.revoke' THEN
    PERFORM stratum_test_lab.staff_step_up(case_operation,expected_target_key,actor.fixture_name,
      '70000000-0000-4000-8000-000000000004');
  END IF;
  before_state := stratum_test_lab.staff_snapshot();
  SELECT count(*)::integer INTO expected_count FROM app_private.staff_sessions AS s
    WHERE s.user_id = actor.user_id AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id)
      AND s.revoked_at IS NULL;
  SELECT count(DISTINCT s.auth_session_id)::integer INTO expected_auth_count FROM app_private.staff_sessions AS s
    WHERE s.user_id = actor.user_id AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id);
  PERFORM stratum_test_lab.staff_begin(case_operation,expected_target_key,actor.fixture_name,'security',correlation);
  context := app_private.require_staff_context();
  IF case_operation = 'sessions.logout' THEN
    PERFORM app_private.staff_logout();
  ELSIF case_operation = 'sessions.revoke' THEN
    PERFORM app_private.staff_revoke_session(target.session_id);
  ELSIF case_operation = 'sessions.revoke_all' THEN
    PERFORM app_private.staff_revoke_all_sessions();
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Unknown fixed synthetic revocation case';
  END IF;
  after_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.assert_true(after_state
      - ARRAY['sessions','step_up','audit','staff_receipts','staff_auth_denials','staff_identity_denials']
    = before_state - ARRAY['sessions','step_up','audit','staff_receipts','staff_auth_denials','staff_identity_denials'],
    'revocation preserves owner membership public identity Auth legal customer consent and replay history');
  PERFORM stratum_test_lab.assert_true(pg_catalog.jsonb_array_length(after_state->'sessions')
    = pg_catalog.jsonb_array_length(before_state->'sessions') AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(before_state->'sessions') AS b(value) WHERE NOT EXISTS (
        SELECT 1 FROM app_private.staff_sessions AS s WHERE s.handle_digest = b.value->>'handle_digest'
          AND (pg_catalog.to_jsonb(s) - CASE WHEN s.handle_digest = actor.handle_digest THEN ARRAY['last_seen_at'] ELSE ARRAY[]::text[] END
            - CASE WHEN s.user_id = actor.user_id AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id)
              THEN ARRAY['revoked_at'] ELSE ARRAY[]::text[] END)
            = (b.value - CASE WHEN s.handle_digest = actor.handle_digest THEN ARRAY['last_seen_at'] ELSE ARRAY[]::text[] END
            - CASE WHEN s.user_id = actor.user_id AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id)
              THEN ARRAY['revoked_at'] ELSE ARRAY[]::text[] END)
          AND CASE WHEN s.handle_digest = actor.handle_digest THEN s.last_seen_at = context.created_at
            ELSE pg_catalog.to_jsonb(s.last_seen_at) = b.value->'last_seen_at' END
          AND CASE WHEN s.user_id = actor.user_id AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id)
              AND b.value->'revoked_at' = 'null'::jsonb
            THEN s.revoked_at >= context.created_at AND s.revoked_at <= pg_catalog.clock_timestamp()
            ELSE coalesce(pg_catalog.to_jsonb(s.revoked_at),'null'::jsonb) = b.value->'revoked_at' END)),
    'retain every private row and first revocation time; only exact authority tuple changes');
  PERFORM stratum_test_lab.assert_true(pg_catalog.jsonb_array_length(after_state->'step_up')
    = pg_catalog.jsonb_array_length(before_state->'step_up') AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements(before_state->'step_up') AS b(value) WHERE NOT EXISTS (
        SELECT 1 FROM app_private.step_up_grants AS g JOIN app_private.staff_sessions AS s ON s.handle_digest = g.session_digest
        WHERE g.session_digest = b.value->>'session_digest' AND g.operation = b.value->>'operation'
          AND g.target_key = b.value->>'target_key'
          AND (pg_catalog.to_jsonb(g) - 'revoked_at' - 'consumed_at') = (b.value - 'revoked_at' - 'consumed_at')
          AND CASE WHEN g.session_digest = actor.handle_digest AND g.operation = case_operation AND g.target_key = expected_target_key
            THEN g.consumed_at = context.created_at
            ELSE coalesce(pg_catalog.to_jsonb(g.consumed_at),'null'::jsonb) = b.value->'consumed_at' END
          AND CASE WHEN s.user_id = actor.user_id AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id)
              AND b.value->'revoked_at' = 'null'::jsonb
            THEN g.revoked_at >= context.created_at AND g.revoked_at <= pg_catalog.clock_timestamp()
            ELSE coalesce(pg_catalog.to_jsonb(g.revoked_at),'null'::jsonb) = b.value->'revoked_at' END)),
    'revoke only affected grants; consume only exact actor grant and retain all replay bindings');
  PERFORM stratum_test_lab.assert_true((SELECT count(*) = expected_auth_count FROM app_private.staff_auth_session_revocations AS r
    WHERE r.user_id = actor.user_id) AND NOT EXISTS (
      SELECT 1 FROM app_private.staff_auth_session_revocations AS r WHERE r.user_id <> actor.user_id
        OR r.reason <> expected_reason OR r.correlation_id <> correlation OR r.revoked_at < context.created_at
        OR r.revoked_at > pg_catalog.clock_timestamp() OR NOT EXISTS (SELECT 1 FROM app_private.staff_sessions AS s
          WHERE s.user_id = actor.user_id AND s.auth_session_id = r.auth_session_id
            AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id))),
    'first durable denials cover exactly the selected owned Auth-session IDs');
  IF case_operation = 'sessions.revoke_all' THEN
    PERFORM stratum_test_lab.assert_true((SELECT count(*) = 1 FROM app_private.staff_identity_revocations)
      AND EXISTS (SELECT 1 FROM app_private.staff_identity_revocations AS r WHERE r.user_id = actor.user_id
        AND r.generation = 1 AND r.reason = 'all_sessions' AND r.correlation_id = correlation
        AND r.auth_sessions_issued_through = r.recorded_at AND r.recorded_at >= context.created_at
        AND r.recorded_at <= pg_catalog.clock_timestamp()), 'identity fence uses one inclusive server observation');
  ELSE
    PERFORM stratum_test_lab.assert_true(after_state->'staff_identity_denials' IS NOT DISTINCT FROM before_state->'staff_identity_denials',
      'single-session revocation does not fence other Auth sessions');
  END IF;
  PERFORM stratum_test_lab.assert_true(pg_catalog.jsonb_array_length(after_state->'audit')
    = pg_catalog.jsonb_array_length(before_state->'audit') + 1
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(before_state->'audit') AS b(value)
      WHERE NOT EXISTS (SELECT 1 FROM app_private.audit_events AS a WHERE pg_catalog.to_jsonb(a) = b.value))
    AND (SELECT count(*) = 1 FROM app_private.audit_events AS a WHERE a.actor_id = actor.user_id
      AND a.operation = case_operation AND a.target_id = audit_target AND a.outcome = 'revoked'
      AND a.correlation_id = correlation AND a.safe_details = pg_catalog.jsonb_build_object('revoked_sessions',expected_count)
      AND a.recorded_at >= context.created_at AND a.recorded_at <= pg_catalog.clock_timestamp()),
    'one bounded count-only audit with exact actor target outcome and correlation');
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (SELECT 1 FROM app_private.operation_contexts)
    AND EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r WHERE r.transaction_id = context.transaction_id
      AND r.backend_pid = context.backend_pid AND r.created_at = context.created_at
      AND r.consumed_at >= r.created_at AND r.finished_at >= r.consumed_at),
    'self-revocation finishes without requiring now-revoked live authority');
  FOR denied_session IN SELECT DISTINCT s.auth_session_id FROM app_private.staff_sessions AS s
    WHERE s.user_id = actor.user_id AND (case_operation = 'sessions.revoke_all' OR s.auth_session_id = target.auth_session_id) LOOP
    PERFORM stratum_test_lab.staff_expect_sqlstate('fixed-revoked-auth-authority-denied', pg_catalog.format(
      'SELECT app_private.require_live_staff_identity(%%L::uuid,%%L::uuid)', actor.user_id,denied_session.auth_session_id));
  END LOOP;
  PERFORM stratum_test_lab.assert_true(app_private.require_live_staff_identity(peer.user_id,peer.auth_session_id)
    = (SELECT s.auth_factor_id FROM app_private.staff_sessions AS s WHERE s.id = peer.session_id), 'other identity remains live');
  IF case_operation = 'sessions.revoke' AND target.session_id <> actor.session_id THEN
    PERFORM app_private.require_live_staff_session(actor.handle_digest,actor.user_id,actor.auth_session_id);
    PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_sessions AS s
      WHERE s.id = actor.session_id AND s.revoked_at IS NULL), 'other owned revoke preserves current private authority');
  END IF;
  PERFORM stratum_test_lab.staff_expect_sqlstate('fixed-revocation-second-finish-denied', 'SELECT app_private.finish_staff_operation()');
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM stratum_test_lab.staff_expect_sqlstate('fixed-revocation-second-bind-denied', pg_catalog.format(
    'SELECT stratum_test_lab.staff_begin(''sessions.list'',%%L,%%L)', peer.user_id::text,peer.fixture_name));
END;
$case$;
$sql$, check_case.operation, check_case.reason, check_case.actor_fixture, check_case.target_fixture));
  END LOOP;
END;
$revocations$;

-- Reject the required audit after each handler's writes. Test both the whole
-- bind/handler action and handler-only rollback of an already bound context.
-- staff_snapshot includes receipts, both denial ledgers, grants, replay and the
-- synthetic constraint definition; the outer helper also restores the setup DDL.
DO $audit_rollback$
DECLARE
  check_case record;
  setup_sql text;
  begin_sql text;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('list', 'sessions.list', '00000000-0000-4000-8000-000000000001', 'SELECT app_private.staff_list_sessions();'),
    ('logout', 'sessions.logout', '00000000-0000-4000-8000-000000000001', 'SELECT app_private.staff_logout();'),
    ('single', 'sessions.revoke', stratum_test_lab.staff_session_id('owner-other')::text,
      'SELECT app_private.staff_revoke_session(stratum_test_lab.staff_session_id(''owner-other''));'),
    ('self', 'sessions.revoke', stratum_test_lab.staff_session_id('owner-current')::text,
      'SELECT app_private.staff_revoke_session(stratum_test_lab.staff_session_id(''owner-current''));'),
    ('all', 'sessions.revoke_all', '00000000-0000-4000-8000-000000000001', 'SELECT app_private.staff_revoke_all_sessions();')
  ) AS cases(label,operation,target_key,invocation) LOOP
    setup_sql := 'SELECT stratum_test_lab.staff_step_up(''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001''); '
      || 'SELECT stratum_test_lab.staff_step_up(''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'',''owner-other'',''70000000-0000-4000-8000-000000000002''); ';
    IF check_case.operation = 'sessions.revoke' THEN
      setup_sql := setup_sql || pg_catalog.format(
        'SELECT stratum_test_lab.staff_step_up(''sessions.revoke'',%L,''owner-current'',''70000000-0000-4000-8000-000000000004''); ',check_case.target_key);
    END IF;
    setup_sql := setup_sql || pg_catalog.format(
      'ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_staff_reject_fixed CHECK (operation <> %L) NOT VALID; ',check_case.operation);
    begin_sql := pg_catalog.format('SELECT stratum_test_lab.staff_begin(%L,%L); ',check_case.operation,check_case.target_key);
    PERFORM stratum_test_lab.staff_denied('fixed-audit-' || check_case.label || '-whole-action-restored',
      setup_sql,begin_sql || check_case.invocation,'23514');
    PERFORM stratum_test_lab.staff_denied('fixed-audit-' || check_case.label || '-bound-context-restored',
      setup_sql || begin_sql,check_case.invocation,'23514');
  END LOOP;
END;
$audit_rollback$;

DO $writer_inputs$
DECLARE
  check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('auth-writer-null-user', 'SELECT app_private.write_staff_auth_session_revocation(NULL,''20000000-0000-4000-8000-000000000001'',''logout'',''60000000-0000-4000-8000-000000000050'')'),
    ('auth-writer-null-session', 'SELECT app_private.write_staff_auth_session_revocation(''00000000-0000-4000-8000-000000000001'',NULL,''logout'',''60000000-0000-4000-8000-000000000050'')'),
    ('auth-writer-null-reason', 'SELECT app_private.write_staff_auth_session_revocation(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',NULL,''60000000-0000-4000-8000-000000000050'')'),
    ('auth-writer-unknown-reason', 'SELECT app_private.write_staff_auth_session_revocation(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''client-selected'',''60000000-0000-4000-8000-000000000050'')'),
    ('auth-writer-null-correlation', 'SELECT app_private.write_staff_auth_session_revocation(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''logout'',NULL)'),
    ('identity-writer-null-user', 'SELECT app_private.write_staff_identity_revocation(NULL,''all_sessions'',''60000000-0000-4000-8000-000000000050'')'),
    ('identity-writer-null-reason', 'SELECT app_private.write_staff_identity_revocation(''00000000-0000-4000-8000-000000000001'',NULL,''60000000-0000-4000-8000-000000000050'')'),
    ('identity-writer-session-only-reason', 'SELECT app_private.write_staff_identity_revocation(''00000000-0000-4000-8000-000000000001'',''logout'',''60000000-0000-4000-8000-000000000050'')'),
    ('identity-writer-unknown-reason', 'SELECT app_private.write_staff_identity_revocation(''00000000-0000-4000-8000-000000000001'',''ALL_SESSIONS'',''60000000-0000-4000-8000-000000000050'')'),
    ('identity-writer-null-correlation', 'SELECT app_private.write_staff_identity_revocation(''00000000-0000-4000-8000-000000000001'',''all_sessions'',NULL)')
  ) AS cases(label,invocation) LOOP
    PERFORM stratum_test_lab.staff_expect_sqlstate(check_case.label,check_case.invocation,'22023');
  END LOOP;
END;
$writer_inputs$;

DO $denial_constraints$
DECLARE
  check_case record;
BEGIN
  FOR check_case IN SELECT * FROM (VALUES
    ('auth-denial-positive-infinite-time',
      'INSERT INTO app_private.staff_auth_session_revocations (user_id,auth_session_id,revoked_at,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''infinity'',''logout'',''60000000-0000-4000-8000-000000000050'')'),
    ('auth-denial-negative-infinite-time',
      'INSERT INTO app_private.staff_auth_session_revocations (user_id,auth_session_id,revoked_at,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''-infinity'',''logout'',''60000000-0000-4000-8000-000000000050'')'),
    ('identity-denial-infinite-cutoff',
      'INSERT INTO app_private.staff_identity_revocations (user_id,auth_sessions_issued_through,reason,correlation_id,recorded_at) VALUES (''00000000-0000-4000-8000-000000000001'',''infinity'',''all_sessions'',''60000000-0000-4000-8000-000000000050'',''infinity'')'),
    ('identity-denial-negative-infinite-cutoff',
      'INSERT INTO app_private.staff_identity_revocations (user_id,auth_sessions_issued_through,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',''-infinity'',''all_sessions'',''60000000-0000-4000-8000-000000000050'')'),
    ('identity-denial-infinite-recording',
      'INSERT INTO app_private.staff_identity_revocations (user_id,auth_sessions_issued_through,reason,correlation_id,recorded_at) VALUES (''00000000-0000-4000-8000-000000000001'',pg_catalog.clock_timestamp(),''all_sessions'',''60000000-0000-4000-8000-000000000050'',''infinity'')'),
    ('identity-denial-zero-generation',
      'INSERT INTO app_private.staff_identity_revocations (user_id,auth_sessions_issued_through,generation,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',pg_catalog.clock_timestamp() - interval ''1 second'',0,''all_sessions'',''60000000-0000-4000-8000-000000000050'')'),
    ('identity-denial-cutoff-after-recording',
      'INSERT INTO app_private.staff_identity_revocations (user_id,auth_sessions_issued_through,reason,correlation_id) VALUES (''00000000-0000-4000-8000-000000000001'',pg_catalog.clock_timestamp() + interval ''1 hour'',''all_sessions'',''60000000-0000-4000-8000-000000000050'')')
  ) AS cases(label,invocation) LOOP
    PERFORM stratum_test_lab.staff_expect_sqlstate(check_case.label,check_case.invocation,'23514');
  END LOOP;
END;
$denial_constraints$;

SELECT stratum_test_lab.staff_case('fixed-logout-denial-survives-auth-row-removal', $sql$
DO $case$
DECLARE
  actor stratum_test_lab.staff_fixture_sessions;
  original_auth auth.sessions;
  before_state jsonb;
  first_denial jsonb;
  recreated_state jsonb;
  repeated_count integer;
BEGIN
  SELECT f.* INTO actor FROM stratum_test_lab.staff_fixture_sessions AS f WHERE f.fixture_name = 'owner-current';
  SELECT a.* INTO original_auth FROM auth.sessions AS a WHERE a.id = actor.auth_session_id;
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all',actor.user_id::text);
  before_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.staff_begin('sessions.logout',actor.user_id::text);
  PERFORM app_private.staff_logout();
  SELECT pg_catalog.to_jsonb(r) INTO first_denial FROM app_private.staff_auth_session_revocations AS r
    WHERE r.user_id = actor.user_id AND r.auth_session_id = actor.auth_session_id;
  PERFORM stratum_test_lab.assert_true(first_denial->>'reason' = 'logout', 'fixed logout records first denial');
  DELETE FROM auth.sessions WHERE id = actor.auth_session_id;
  PERFORM stratum_test_lab.assert_true((SELECT pg_catalog.to_jsonb(r) = first_denial
    FROM app_private.staff_auth_session_revocations AS r WHERE r.user_id = actor.user_id AND r.auth_session_id = actor.auth_session_id),
    'denial has no cascading dependency on removable Auth-session row');
  -- Contrived lab reappearance of the same session UUID, even with a newer time,
  -- cannot bypass its durable tuple denial. This is not hosted refresh evidence.
  INSERT INTO auth.sessions (id,user_id,aal,factor_id,not_after,created_at)
    VALUES (original_auth.id,original_auth.user_id,original_auth.aal,original_auth.factor_id,
      original_auth.not_after,pg_catalog.clock_timestamp());
  PERFORM stratum_test_lab.staff_expect_sqlstate('logout-reappearing-auth-session-remains-denied', pg_catalog.format(
    'SELECT app_private.require_live_staff_identity(%L::uuid,%L::uuid)',actor.user_id,actor.auth_session_id));
  PERFORM stratum_test_lab.staff_expect_sqlstate('logout-reappearing-auth-cannot-admit-new-handle', pg_catalog.format(
    'SELECT app_private.admit_staff_session(repeat(''f'',64),%L::uuid,%L::uuid)',actor.user_id,actor.auth_session_id));
  recreated_state := stratum_test_lab.staff_snapshot();
  repeated_count := app_private.write_staff_auth_session_revocation(actor.user_id,actor.auth_session_id,'single_session',
    '60000000-0000-4000-8000-000000000051');
  PERFORM stratum_test_lab.assert_true(repeated_count = 0 AND stratum_test_lab.staff_snapshot() = recreated_state
    AND (SELECT pg_catalog.to_jsonb(r) = first_denial FROM app_private.staff_auth_session_revocations AS r
      WHERE r.user_id = actor.user_id AND r.auth_session_id = actor.auth_session_id),
    'repeated internal denial preserves first time reason correlation grants and evidence');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot()
      - ARRAY['sessions','step_up','audit','auth_sessions','staff_auth_denials','staff_receipts']
    = before_state - ARRAY['sessions','step_up','audit','auth_sessions','staff_auth_denials','staff_receipts'],
    'Auth-session removal and private revocation preserve permanent membership and independent history');
END;
$case$;
$sql$);

SELECT stratum_test_lab.staff_case('fixed-all-inclusive-original-issuance-and-newer-gates', $sql$
DO $case$
DECLARE
  actor stratum_test_lab.staff_fixture_sessions;
  fence app_private.staff_identity_revocations;
  before_state jsonb;
  original_time timestamptz;
  new_auth_id uuid := '20000000-0000-4000-8000-000000000103'::uuid;
  admitted_id uuid;
BEGIN
  SELECT f.* INTO actor FROM stratum_test_lab.staff_fixture_sessions AS f WHERE f.fixture_name = 'owner-current';
  PERFORM stratum_test_lab.staff_step_up('sessions.revoke_all',actor.user_id::text);
  before_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.staff_begin('sessions.revoke_all',actor.user_id::text);
  PERFORM app_private.staff_revoke_all_sessions();
  SELECT r.* INTO fence FROM app_private.staff_identity_revocations AS r WHERE r.user_id = actor.user_id;
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (SELECT 1 FROM app_private.staff_sessions AS s
      WHERE s.auth_session_id = '20000000-0000-4000-8000-000000000102'::uuid)
    AND NOT EXISTS (SELECT 1 FROM app_private.staff_auth_session_revocations AS r
      WHERE r.auth_session_id = '20000000-0000-4000-8000-000000000102'::uuid),
    'never-admitted old Auth session is fenced without inventing private or per-session rows');
  PERFORM stratum_test_lab.staff_expect_sqlstate('all-fence-denies-never-admitted-old-auth',
    'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')');
  PERFORM stratum_test_lab.staff_expect_sqlstate('all-fence-denies-admission-from-old-auth',
    'SELECT app_private.admit_staff_session(repeat(''f'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')');
  -- Set equality only in the synthetic nullable Auth fixture to exercise <=.
  UPDATE auth.sessions SET created_at = fence.auth_sessions_issued_through
    WHERE id = '20000000-0000-4000-8000-000000000102'::uuid;
  PERFORM stratum_test_lab.staff_expect_sqlstate('all-fence-cutoff-equality-is-denied',
    'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')');
  SELECT a.created_at INTO original_time FROM auth.sessions AS a WHERE a.id = '20000000-0000-4000-8000-000000000102'::uuid;
  -- Fictitious GUCs only: no signed token or refresh integration is manufactured.
  PERFORM pg_catalog.set_config('request.jwt.claims',pg_catalog.jsonb_build_object(
    'sub',actor.user_id,'session_id','20000000-0000-4000-8000-000000000102','aal','aal2',
    'iat',extract(epoch FROM pg_catalog.clock_timestamp() + interval '1 hour'))::text,true);
  PERFORM pg_catalog.set_config('app.user_id',actor.user_id::text,true);
  PERFORM pg_catalog.set_config('app.aal','aal2',true);
  PERFORM stratum_test_lab.staff_expect_sqlstate('all-refreshed-shaped-iat-cannot-cross-original-fence',
    'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000102'')');
  PERFORM stratum_test_lab.assert_true((SELECT a.created_at = original_time FROM auth.sessions AS a
    WHERE a.id = '20000000-0000-4000-8000-000000000102'::uuid), 'claim changes do not change original Auth issuance');
  INSERT INTO auth.sessions (id,user_id,aal,factor_id,not_after,created_at) VALUES
    (new_auth_id,actor.user_id,'aal2','10000000-0000-4000-8000-000000000001',
      pg_catalog.clock_timestamp() + interval '1 hour',pg_catalog.clock_timestamp());
  PERFORM stratum_test_lab.assert_true((SELECT a.created_at > fence.auth_sessions_issued_through FROM auth.sessions AS a
    WHERE a.id = new_auth_id), 'distinct new Auth session has newer original issuance');
  PERFORM stratum_test_lab.staff_denied('newer-auth-still-requires-confirmed-email',
    'UPDATE auth.users SET email_confirmed_at = NULL WHERE id = ''00000000-0000-4000-8000-000000000001''::uuid;',
    'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000103'')');
  PERFORM stratum_test_lab.staff_denied('newer-auth-still-requires-aal2',
    'UPDATE auth.sessions SET aal = ''aal1'' WHERE id = ''20000000-0000-4000-8000-000000000103''::uuid;',
    'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000103'')');
  PERFORM stratum_test_lab.staff_denied('newer-auth-still-requires-owned-totp-factor',
    'UPDATE auth.sessions SET factor_id = ''10000000-0000-4000-8000-000000000002''::uuid WHERE id = ''20000000-0000-4000-8000-000000000103''::uuid;',
    'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000103'')');
  PERFORM stratum_test_lab.staff_denied('newer-auth-still-requires-current-staff-assent',
    'DELETE FROM app_private.legal_acceptances WHERE user_id = ''00000000-0000-4000-8000-000000000001''::uuid AND document_id IN (SELECT id FROM app_private.legal_documents WHERE audience = ''staff'' AND kind = ''terms'');',
    'SELECT app_private.require_live_staff_identity(''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000103'')');
  PERFORM stratum_test_lab.assert_true(app_private.require_live_staff_identity(actor.user_id,new_auth_id)
    = '10000000-0000-4000-8000-000000000001'::uuid, 'newer identity still satisfies all independent SQL gates');
  SELECT a.session_id INTO admitted_id FROM app_private.admit_staff_session(repeat('f',64),actor.user_id,new_auth_id) AS a;
  PERFORM app_private.require_live_staff_session(repeat('f',64),actor.user_id,new_auth_id);
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_sessions AS s WHERE s.id = admitted_id
    AND s.handle_digest = repeat('f',64) AND s.auth_session_id = new_auth_id AND s.revoked_at IS NULL
    AND s.auth_factor_id = '10000000-0000-4000-8000-000000000001'::uuid), 'new Auth session needs its own factor-bound private admission');
  PERFORM stratum_test_lab.staff_expect_sqlstate('newer-live-handle-cannot-rebind-spent-transaction', pg_catalog.format(
    'SELECT app_private.begin_staff_operation(repeat(''f'',64),%L::uuid,%L::uuid,''sessions.list'',%L,''security'',''60000000-0000-4000-8000-000000000052'')',
    actor.user_id,new_auth_id,actor.user_id::text));
  PERFORM stratum_test_lab.assert_true((SELECT pg_catalog.to_jsonb(r) = pg_catalog.to_jsonb(fence)
    FROM app_private.staff_identity_revocations AS r WHERE r.user_id = actor.user_id), 'new admission does not erase or lower identity fence');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot()
      - ARRAY['sessions','step_up','audit','auth_sessions','staff_auth_denials','staff_identity_denials','staff_receipts']
    = before_state - ARRAY['sessions','step_up','audit','auth_sessions','staff_auth_denials','staff_identity_denials','staff_receipts'],
    'all-session revocation and synthetic newer-session probes preserve permanent membership legal consent customer and replay history');
END;
$case$;
$sql$);

SELECT stratum_test_lab.staff_case('internal-identity-fence-simulated-clock-regression', $sql$
DO $case$
DECLARE
  before_state jsonb := stratum_test_lab.staff_snapshot();
  cutoff timestamptz := pg_catalog.clock_timestamp() + interval '2 hours';
  recorded timestamptz := cutoff + interval '1 hour';
  first_auth_denials jsonb;
  first_count integer;
  repeated_count integer;
BEGIN
  -- Synthetic prior server observation ahead of the current clock. No system
  -- clock is changed, and the writer still has no caller timestamp parameter.
  INSERT INTO app_private.staff_identity_revocations
    (user_id,auth_sessions_issued_through,generation,reason,correlation_id,recorded_at)
  VALUES ('00000000-0000-4000-8000-000000000001',cutoff,7,'all_sessions',
    '60000000-0000-4000-8000-000000000060',recorded);
  SELECT count(*)::integer INTO first_count FROM app_private.staff_sessions AS s
    WHERE s.user_id = '00000000-0000-4000-8000-000000000001'::uuid AND s.revoked_at IS NULL;
  PERFORM stratum_test_lab.assert_true(app_private.write_staff_identity_revocation(
    '00000000-0000-4000-8000-000000000001','recovery','60000000-0000-4000-8000-000000000061') = first_count,
    'internal identity writer counts only newly revoked private rows');
  first_auth_denials := stratum_test_lab.staff_snapshot()->'staff_auth_denials';
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.staff_identity_revocations AS r
    WHERE r.user_id = '00000000-0000-4000-8000-000000000001'::uuid AND r.generation = 8
      AND r.auth_sessions_issued_through = cutoff AND r.recorded_at = recorded AND r.reason = 'recovery'
      AND r.correlation_id = '60000000-0000-4000-8000-000000000061'::uuid), 'greatest preserves both earlier higher observations');
  repeated_count := app_private.write_staff_identity_revocation('00000000-0000-4000-8000-000000000001',
    'deactivation','60000000-0000-4000-8000-000000000062');
  PERFORM stratum_test_lab.assert_true(repeated_count = 0 AND EXISTS (SELECT 1 FROM app_private.staff_identity_revocations AS r
    WHERE r.user_id = '00000000-0000-4000-8000-000000000001'::uuid AND r.generation = 9
      AND r.auth_sessions_issued_through = cutoff AND r.recorded_at = recorded AND r.reason = 'deactivation'
      AND r.correlation_id = '60000000-0000-4000-8000-000000000062'::uuid)
    AND stratum_test_lab.staff_snapshot()->'staff_auth_denials' = first_auth_denials,
    'each conflict increments generation without replacing first per-session denial');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot()
      - ARRAY['sessions','staff_auth_denials','staff_identity_denials']
    = before_state - ARRAY['sessions','staff_auth_denials','staff_identity_denials'],
    'internal reason strings do not deactivate membership delete Auth or rewrite independent history');
  PERFORM stratum_test_lab.assert_true(pg_catalog.jsonb_array_length(stratum_test_lab.staff_snapshot()->'sessions')
    = pg_catalog.jsonb_array_length(before_state->'sessions'), 'monotonic fence retains one-handle admission evidence');
END;
$case$;
$sql$);
COMMIT;
