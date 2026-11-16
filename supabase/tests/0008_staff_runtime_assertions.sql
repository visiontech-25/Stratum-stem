-- SYNTHETIC POST-GRANT STAFF ASSERTIONS ONLY. NEVER APPLY TO A HOSTED DATABASE.
-- Independent staff-runtime branch: pre-grant 0005/0006 first, then
-- permissions/0002_staff_operations.sql, then this file. Owner/pre-grant inputs
-- stay unchanged. Source authored, NOT RUN; nested assertions are not actual
-- outer-COMMIT/concurrency, hosted Auth, signed MFA, TLS or isolation evidence.
BEGIN;
SELECT stratum_test_lab.staff_guard();

-- Check effective privileges, including PUBLIC/inherited/column ACLs, rather
-- than just looking for the desired GRANT text. The operator installer remains
-- bootstrap-only; its closed synthetic state confers no runtime authority.
DO $surface$
DECLARE
  caller text;
  routine record;
  relation record;
  column_row record;
  ordinal integer;
  allowed boolean;
  admin_calls oid[] := ARRAY[
    'app_private.admit_staff_session(text,uuid,uuid)'::regprocedure::oid,
    'app_private.record_staff_step_up(text,uuid,uuid,text,text,text,uuid,uuid)'::regprocedure::oid,
    'app_private.begin_staff_operation(text,uuid,uuid,text,text,text,uuid)'::regprocedure::oid,
    'app_private.staff_list_sessions()'::regprocedure::oid,
    'app_private.staff_logout()'::regprocedure::oid,
    'app_private.staff_revoke_session(uuid)'::regprocedure::oid,
    'app_private.staff_revoke_all_sessions()'::regprocedure::oid
  ];
BEGIN
  FOREACH caller IN ARRAY ARRAY['anon','authenticated','service_role','stratum_admin',
    'stratum_ingest','stratum_payment','stratum_outbox','stratum_demo','stratum_bootstrap'] LOOP
    PERFORM stratum_test_lab.assert_true(EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles AS r WHERE r.rolname = caller
        AND NOT r.rolcanlogin AND NOT r.rolsuper
        AND NOT r.rolcreatedb AND NOT r.rolcreaterole AND NOT r.rolreplication AND NOT r.rolbypassrls
        AND (caller IN ('anon','authenticated','service_role') OR NOT r.rolinherit)),
      'runtime-role-attributes-' || caller);
    PERFORM stratum_test_lab.assert_true(
      NOT pg_catalog.pg_has_role(caller, 'stratum_migrator', 'MEMBER')
      AND (caller = 'stratum_bootstrap' OR NOT pg_catalog.pg_has_role(caller, 'stratum_bootstrap', 'MEMBER'))
      AND (caller = 'stratum_admin' OR NOT pg_catalog.pg_has_role(caller, 'stratum_admin', 'MEMBER')),
      'runtime-no-authority-membership-' || caller);
    PERFORM stratum_test_lab.assert_true(
      pg_catalog.has_schema_privilege(caller, 'app_private', 'USAGE') = (caller IN ('stratum_admin','stratum_bootstrap'))
      AND NOT pg_catalog.has_schema_privilege(caller, 'app_private', 'CREATE'),
      'runtime-schema-surface-' || caller);
    PERFORM stratum_test_lab.assert_true(
      NOT pg_catalog.has_schema_privilege(caller, 'app_auth_bridge', 'USAGE,CREATE')
      AND NOT pg_catalog.has_function_privilege(caller,
        'app_auth_bridge.require_install_context(boolean)', 'EXECUTE'),
      'runtime-no-auth-bridge-authority-' || caller);
    FOR routine IN SELECT p.* FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace WHERE n.nspname = 'app_private' LOOP
      allowed := (caller = 'stratum_admin' AND routine.oid = ANY(admin_calls))
        OR (caller = 'stratum_bootstrap'
          AND routine.oid = 'app_private.operator_establish_owner(uuid,uuid,text,text)'::regprocedure::oid);
      PERFORM stratum_test_lab.assert_true(
        pg_catalog.has_function_privilege(caller, routine.oid, 'EXECUTE') = allowed
        AND NOT pg_catalog.has_function_privilege(caller, routine.oid, 'EXECUTE WITH GRANT OPTION'),
        'runtime-exact-function-surface-' || caller || '-' || routine.proname);
      IF allowed THEN
        PERFORM stratum_test_lab.assert_true(routine.prosecdef
          AND routine.proowner = 'stratum_migrator'::regrole::oid
          AND routine.proconfig = ARRAY['search_path=pg_catalog']::text[],
          'runtime-fixed-definer-' || routine.proname);
      END IF;
    END LOOP;
    ordinal := 0;
    FOR relation IN SELECT c.* FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('app_private','app_auth_bridge','auth','stratum_test_lab') AND c.relkind IN ('r','p','v','m','S') LOOP
      ordinal := ordinal + 1;
      IF relation.relkind = 'S' THEN
        PERFORM stratum_test_lab.assert_true(
          NOT pg_catalog.has_sequence_privilege(caller, relation.oid, 'USAGE,SELECT,UPDATE'),
          'runtime-no-sequence-' || caller || '-' || ordinal);
      ELSE
        PERFORM stratum_test_lab.assert_true(
          NOT pg_catalog.has_table_privilege(caller, relation.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),
          'runtime-no-table-' || caller || '-' || ordinal);
        FOR column_row IN SELECT a.attnum FROM pg_catalog.pg_attribute AS a
          WHERE a.attrelid = relation.oid AND a.attnum > 0 AND NOT a.attisdropped LOOP
          PERFORM stratum_test_lab.assert_true(
            NOT pg_catalog.has_column_privilege(caller, relation.oid, column_row.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'),
            'runtime-no-column-' || caller || '-' || ordinal);
        END LOOP;
      END IF;
      IF relation.relnamespace = 'app_private'::regnamespace::oid AND relation.relkind IN ('r','p') THEN
        PERFORM stratum_test_lab.assert_true(relation.relrowsecurity, 'runtime-private-rls-' || ordinal);
      END IF;
    END LOOP;
    FOR routine IN SELECT p.oid FROM pg_catalog.pg_proc AS p
      WHERE p.pronamespace = 'stratum_test_lab'::regnamespace::oid LOOP
      PERFORM stratum_test_lab.assert_true(NOT pg_catalog.has_function_privilege(caller, routine.oid, 'EXECUTE'),
        'runtime-no-lab-functions-' || caller);
    END LOOP;
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-table-read',
      pg_catalog.format('SET LOCAL ROLE %I; SELECT id FROM app_private.staff_sessions',caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-table-write',
      pg_catalog.format('SET LOCAL ROLE %I; UPDATE app_private.staff_sessions SET revoked_at = NULL WHERE false',caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-auth-read',
      pg_catalog.format('SET LOCAL ROLE %I; SELECT id,created_at FROM auth.sessions',caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-bridge-read',
      pg_catalog.format('SET LOCAL ROLE %I; SELECT id,created_at FROM app_auth_bridge.sessions',caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-bridge-write',
      pg_catalog.format('SET LOCAL ROLE %I; UPDATE app_auth_bridge.users SET email = email WHERE false',caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-bridge-installer',
      pg_catalog.format('SET LOCAL ROLE %I; SELECT app_auth_bridge.require_install_context(false)',caller));
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-lab-dispatch',
      pg_catalog.format('SET LOCAL ROLE %I; SELECT stratum_test_lab.staff_guard()',caller));
    IF caller <> 'stratum_admin' THEN
      PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-' || pg_catalog.replace(caller,'_','-') || '-begin',
        pg_catalog.format('SET LOCAL ROLE %I; SELECT app_private.begin_staff_operation(repeat(''b'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',''sessions.list'',''00000000-0000-4000-8000-000000000001'',''security'',''60000000-0000-4000-8000-000000000001'')',caller));
    END IF;
  END LOOP;
END;
$surface$;

DO $denials$
DECLARE
  invocation text;
  ordinal integer := 0;
BEGIN
  FOREACH invocation IN ARRAY ARRAY[
    'app_private.require_live_staff_identity(NULL::uuid,NULL::uuid)',
    'app_private.require_live_staff_session(NULL::text,NULL::uuid,NULL::uuid)',
    'app_private.require_staff_context()', 'app_private.verified_staff_id()',
    'app_private.verified_aal2()', 'app_private.is_superuser()', 'app_private.is_cofounder()',
    'app_private.can_edit(''site_content'')', 'app_private.can_manage_membership(''staff'',''update'')',
    'app_private.consume_staff_operation(''sessions.list'',''security'')', 'app_private.finish_staff_operation()',
    'app_private.write_staff_auth_session_revocation(NULL::uuid,NULL::uuid,''logout'',NULL::uuid)',
    'app_private.write_staff_identity_revocation(NULL::uuid,''all_sessions'',NULL::uuid)',
    'app_private.operator_establish_owner(NULL::uuid,NULL::uuid,NULL::text,NULL::text)',
    'app_private.staff_list_sessions()', 'app_private.staff_logout()',
    'app_private.staff_revoke_session(NULL::uuid)', 'app_private.staff_revoke_all_sessions()'
  ] LOOP
    ordinal := ordinal + 1;
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-admin-denied-' || ordinal,
      'SET LOCAL ROLE stratum_admin; SELECT ' || invocation);
  END LOOP;
  -- Granted admission reaches its validator, rather than failing at the ACL.
  PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-invalid-admission-digest',
    'SET LOCAL ROLE stratum_admin; SELECT app_private.admit_staff_session(''invalid'',NULL::uuid,NULL::uuid)', '22023');
  PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-unverified-admission',
    'SET LOCAL ROLE stratum_admin; SELECT app_private.admit_staff_session(repeat(''f'',64),NULL::uuid,NULL::uuid)');
  PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-unverified-step-up',
    'SET LOCAL ROLE stratum_admin; SELECT app_private.record_staff_step_up(repeat(''b'',64),NULL::uuid,NULL::uuid,''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'',''security'',NULL::uuid,NULL::uuid)');
  FOR invocation IN SELECT value FROM (VALUES
    ('NULL::text,''00000000-0000-4000-8000-000000000001'',''security'''),
    ('''caller.operation'',''00000000-0000-4000-8000-000000000001'',''security'''),
    ('''sessions.list'',''00000000-0000-4000-8000-000000000002'',''security'''),
    ('''sessions.list'',''00000000-0000-4000-8000-000000000001'',''own_profile'''),
    ('''sessions.revoke_all'',''00000000-0000-4000-8000-000000000001'',''security''')
  ) AS cases(value) LOOP
    ordinal := ordinal + 1;
    PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-invalid-binding-' || ordinal,
      'SET LOCAL ROLE stratum_admin; SELECT app_private.begin_staff_operation(repeat(''b'',64),''00000000-0000-4000-8000-000000000001'',''20000000-0000-4000-8000-000000000001'',' || invocation || ',''60000000-0000-4000-8000-000000000001'')');
  END LOOP;
END;
$denials$;

-- Rollback-only restricted-role successes. Operator observations happen AFTER
-- RESET ROLE, never inside a runtime RPC. Each nested case restores all state.
DO $fixed$
DECLARE
  operation_row record;
BEGIN
  FOR operation_row IN SELECT * FROM (VALUES
    ('list','sessions.list',false,'PERFORM app_private.staff_list_sessions()'),
    ('logout','sessions.logout',false,'PERFORM app_private.staff_logout()'),
    ('single','sessions.revoke',true,'PERFORM app_private.staff_revoke_session(%L::uuid)'),
    ('all','sessions.revoke_all',true,'PERFORM app_private.staff_revoke_all_sessions()')
  ) AS operations(label,operation,needs_step_up,invocation) LOOP
    PERFORM stratum_test_lab.staff_case('runtime-fixed-' || operation_row.label, pg_catalog.format($sql$
DO $case$
DECLARE
  actor stratum_test_lab.staff_fixture_sessions;
  target_id uuid;
  target_key text;
  factor_id uuid;
  before_state jsonb;
  after_state jsonb;
  snapshot_key text;
  active_transaction bigint := pg_catalog.pg_current_xact_id()::text::bigint;
BEGIN
  SELECT s.* INTO actor FROM stratum_test_lab.staff_fixture_sessions AS s WHERE s.fixture_name = 'owner-current';
  SELECT s.auth_factor_id INTO factor_id FROM app_private.staff_sessions AS s WHERE s.id = actor.session_id;
  target_id := stratum_test_lab.staff_session_id('owner-other');
  target_key := CASE WHEN %L = 'single' THEN target_id::text ELSE actor.user_id::text END;
  IF %L::boolean THEN PERFORM stratum_test_lab.staff_prepare_challenge(); END IF;
  before_state := stratum_test_lab.staff_snapshot();
  SET LOCAL ROLE stratum_admin;
  IF %L::boolean THEN
    PERFORM app_private.record_staff_step_up(actor.handle_digest,actor.user_id,actor.auth_session_id,
      %L,target_key,'security','70000000-0000-4000-8000-000000000001',factor_id);
  END IF;
  PERFORM app_private.begin_staff_operation(actor.handle_digest,actor.user_id,actor.auth_session_id,
    %L,target_key,'security','60000000-0000-4000-8000-000000000001');
  %s;
  RESET ROLE;
  after_state := stratum_test_lab.staff_snapshot();
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (SELECT 1 FROM app_private.operation_contexts)
    AND EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r
      WHERE r.transaction_id = active_transaction AND r.backend_pid = pg_catalog.pg_backend_pid()
        AND pg_catalog.isfinite(r.created_at) AND pg_catalog.isfinite(r.consumed_at)
        AND pg_catalog.isfinite(r.finished_at) AND r.consumed_at >= r.created_at AND r.finished_at >= r.consumed_at),
    'runtime-fixed-handler-finishes');
  PERFORM stratum_test_lab.assert_true((SELECT count(*) FROM app_private.audit_events)
    = coalesce(pg_catalog.jsonb_array_length(before_state->'audit'),0) + CASE WHEN %L::boolean THEN 2 ELSE 1 END,
    'runtime-fixed-required-audit-count');
  PERFORM stratum_test_lab.assert_true(EXISTS (SELECT 1 FROM app_private.audit_events AS a
    WHERE a.operation = %L AND a.actor_id = actor.user_id
      AND a.correlation_id = '60000000-0000-4000-8000-000000000001'), 'runtime-fixed-required-audit');
  FOR snapshot_key IN SELECT pg_catalog.jsonb_object_keys(before_state) LOOP
    IF snapshot_key NOT IN ('sessions','step_up','staff_mfa','audit','staff_receipts','staff_auth_denials','staff_identity_denials') THEN
      PERFORM stratum_test_lab.assert_true(before_state->snapshot_key IS NOT DISTINCT FROM after_state->snapshot_key,
        'runtime-fixed-unrelated-state-' || snapshot_key);
    END IF;
  END LOOP;
  PERFORM stratum_test_lab.staff_expect_sqlstate('runtime-fixed-no-second-binding',pg_catalog.format(
    'SET LOCAL ROLE stratum_admin; SELECT app_private.begin_staff_operation(%%L,%%L::uuid,%%L::uuid,''sessions.list'',%%L,''security'',''60000000-0000-4000-8000-000000000001'')',
    actor.handle_digest,actor.user_id,actor.auth_session_id,actor.user_id::text));
END;
$case$;
$sql$,operation_row.label,operation_row.needs_step_up,operation_row.needs_step_up,
      operation_row.operation,operation_row.operation,
      CASE WHEN operation_row.label = 'single' THEN pg_catalog.format(operation_row.invocation,
        stratum_test_lab.staff_session_id('owner-other')) ELSE operation_row.invocation END,
      operation_row.needs_step_up,operation_row.operation));
  END LOOP;
END;
$fixed$;
COMMIT;
