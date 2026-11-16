-- SYNTHETIC BRIDGE/NATIVE-FK ASSERTIONS ONLY. NEVER APPLY TO A HOSTED DATABASE.
-- NOT RUN. Ordered --sql input AFTER owner seeds and the installed migrations.
-- Owner branch: nine Auth FKs. Independent staff branch: twelve Auth FKs.
-- No owner ceremony or runtime grant is performed. Nested exceptions below test
-- rollback source only, NOT actual outer-COMMIT/concurrent/provider behaviour.
BEGIN;
DO $guard$
BEGIN
  IF session_user <> 'stratum_test_operator' OR current_user <> session_user
    OR pg_catalog.inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only) THEN
    RAISE EXCEPTION 'Bridge assertions require the isolated synthetic operator';
  END IF;
END;
$guard$;
SELECT app_auth_bridge.require_install_context(false);

DO $bridge$
DECLARE
  relation record;
  caller text;
  before_projection jsonb;
  restricted_projection jsonb;
BEGIN
  PERFORM stratum_test_lab.assert_true((SELECT count(*) FROM pg_catalog.pg_class
    WHERE relnamespace = 'app_auth_bridge'::regnamespace) = 4,
    'bridge-exact-four-relations');
  PERFORM stratum_test_lab.assert_true((SELECT count(*) FROM pg_catalog.pg_proc
    WHERE pronamespace = 'app_auth_bridge'::regnamespace) = 1 AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_proc
      WHERE oid = 'app_auth_bridge.require_install_context(boolean)'::regprocedure
        AND NOT prosecdef AND proowner = session_user::regrole::oid
        AND proconfig = ARRAY['search_path=pg_catalog']::text[]),
    'bridge-operator-owned-invoker-validator');
  PERFORM stratum_test_lab.assert_true(
    pg_catalog.has_schema_privilege('stratum_migrator','app_auth_bridge','USAGE')
    AND NOT pg_catalog.has_schema_privilege('stratum_migrator','app_auth_bridge','CREATE')
    AND NOT pg_catalog.has_schema_privilege('stratum_migrator','auth','USAGE,CREATE'),
    'bridge-migrator-schema-boundary');
  FOR relation IN SELECT * FROM (VALUES
    ('users',ARRAY['id','email','email_confirmed_at','banned_until'],
      ARRAY['uuid','text','timestamp with time zone','timestamp with time zone']),
    ('sessions',ARRAY['id','user_id','aal','factor_id','not_after','created_at'],
      ARRAY['uuid','uuid','text','uuid','timestamp with time zone','timestamp with time zone']),
    ('mfa_factors',ARRAY['id','user_id','factor_type','status'],ARRAY['uuid','uuid','text','text']),
    ('mfa_challenges',ARRAY['id','factor_id','verified_at'],ARRAY['uuid','uuid','timestamp with time zone'])
  ) AS views(relation_name,column_names,column_types) LOOP
    PERFORM stratum_test_lab.assert_true(EXISTS (
      SELECT 1 FROM pg_catalog.pg_class AS c
      WHERE c.oid = pg_catalog.to_regclass('app_auth_bridge.' || relation.relation_name)
        AND c.relkind = 'v' AND c.relowner = session_user::regrole::oid
        AND c.reloptions = ARRAY['security_barrier=true','security_invoker=false']::text[]
        AND (SELECT pg_catalog.array_agg(a.attname::text ORDER BY a.attnum)
          FROM pg_catalog.pg_attribute AS a WHERE a.attrelid = c.oid
            AND a.attnum > 0 AND NOT a.attisdropped) = relation.column_names
        AND (SELECT pg_catalog.array_agg(pg_catalog.format_type(a.atttypid,a.atttypmod) ORDER BY a.attnum)
          FROM pg_catalog.pg_attribute AS a WHERE a.attrelid = c.oid
            AND a.attnum > 0 AND NOT a.attisdropped) = relation.column_types
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute AS a
          JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
          WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
            AND t.typnamespace <> 'pg_catalog'::regnamespace)),
      'bridge-exact-built-in-projection-' || relation.relation_name);
    PERFORM stratum_test_lab.assert_true(
      pg_catalog.has_table_privilege('stratum_migrator','app_auth_bridge.' || relation.relation_name,'SELECT')
      AND NOT pg_catalog.has_table_privilege('stratum_migrator','app_auth_bridge.' || relation.relation_name,
        'SELECT WITH GRANT OPTION,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute AS a
        WHERE a.attrelid = pg_catalog.to_regclass('app_auth_bridge.' || relation.relation_name)
          AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_catalog.has_column_privilege('stratum_migrator',a.attrelid,a.attnum,
            'SELECT WITH GRANT OPTION,INSERT,UPDATE,REFERENCES')),
      'bridge-select-only-no-redelegation-' || relation.relation_name);
  END LOOP;
  FOREACH caller IN ARRAY ARRAY['anon','authenticated','service_role','stratum_admin',
    'stratum_ingest','stratum_payment','stratum_outbox','stratum_demo','stratum_bootstrap'] LOOP
    PERFORM stratum_test_lab.assert_true(
      NOT pg_catalog.has_schema_privilege(caller,'app_auth_bridge','USAGE,CREATE')
      AND NOT pg_catalog.has_function_privilege(caller,
        'app_auth_bridge.require_install_context(boolean)','EXECUTE')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class AS c
        WHERE c.relnamespace = 'app_auth_bridge'::regnamespace
          AND (pg_catalog.has_table_privilege(caller,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute AS a
              WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                AND pg_catalog.has_column_privilege(caller,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')))),
      'bridge-no-runtime-authority-' || caller);
  END LOOP;
  -- Compare the actual seeded projections across the role boundary. Assertions
  -- execute only after RESET ROLE; no lab helper is lent to the migrator.
  SELECT pg_catalog.jsonb_build_object(
    'users',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(u) ORDER BY u.id) FROM app_auth_bridge.users AS u),
    'sessions',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s) ORDER BY s.id) FROM app_auth_bridge.sessions AS s),
    'factors',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) ORDER BY f.id) FROM app_auth_bridge.mfa_factors AS f),
    'challenges',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) ORDER BY c.id) FROM app_auth_bridge.mfa_challenges AS c)
  ) INTO before_projection;
  SET LOCAL ROLE stratum_migrator;
  SELECT pg_catalog.jsonb_build_object(
    'users',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(u) ORDER BY u.id) FROM app_auth_bridge.users AS u),
    'sessions',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s) ORDER BY s.id) FROM app_auth_bridge.sessions AS s),
    'factors',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) ORDER BY f.id) FROM app_auth_bridge.mfa_factors AS f),
    'challenges',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) ORDER BY c.id) FROM app_auth_bridge.mfa_challenges AS c)
  ) INTO restricted_projection;
  RESET ROLE;
  PERFORM stratum_test_lab.assert_true(before_projection = restricted_projection
    AND pg_catalog.jsonb_array_length(before_projection->'users') >= 3,
    'bridge-migrator-actual-seeded-reads');
END;
$bridge$;
SELECT stratum_test_lab.expect_sqlstate('bridge-migrator-no-direct-auth',
  'SET LOCAL ROLE stratum_migrator; SELECT id FROM auth.users','42501');
SELECT stratum_test_lab.expect_sqlstate('bridge-migrator-no-write',
  'SET LOCAL ROLE stratum_migrator; UPDATE app_auth_bridge.users SET email = email WHERE false','42501');
SELECT stratum_test_lab.expect_sqlstate('bridge-migrator-no-installer',
  'SET LOCAL ROLE stratum_migrator; SELECT app_auth_bridge.require_install_context(false)','42501');

DO $membership$
DECLARE
  before_edges jsonb;
  after_edges jsonb;
BEGIN
  -- The seed snapshot covers DATA, not catalog memberships. Compare all edges
  -- involving this role explicitly, including grantor and all three options.
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) ORDER BY e.roleid,e.member,e.grantor),'[]'::jsonb)
    INTO before_edges FROM pg_catalog.pg_auth_members AS e
    WHERE e.roleid = 'stratum_migrator'::regrole OR e.member = 'stratum_migrator'::regrole;
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I',session_user,session_user);
  PERFORM app_auth_bridge.require_install_context(true);
  PERFORM stratum_test_lab.expect_sqlstate('bridge-wrong-expected-inheritance',
    'SELECT app_auth_bridge.require_install_context(false)','P0001');
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT FALSE GRANTED BY %I',session_user,session_user);
  PERFORM app_auth_bridge.require_install_context(false);
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) ORDER BY e.roleid,e.member,e.grantor),'[]'::jsonb)
    INTO after_edges FROM pg_catalog.pg_auth_members AS e
    WHERE e.roleid = 'stratum_migrator'::regrole OR e.member = 'stratum_migrator'::regrole;
  PERFORM stratum_test_lab.assert_true(before_edges = after_edges,'bridge-inherit-toggle-retains-exact-edges');

  PERFORM stratum_test_lab.expect_sqlstate('bridge-extra-principal-refused',pg_catalog.format(
    'GRANT stratum_migrator TO stratum_demo WITH ADMIN FALSE, INHERIT FALSE, SET FALSE GRANTED BY %I; SELECT app_auth_bridge.require_install_context(false)',
    session_user),'P0001');
  PERFORM stratum_test_lab.expect_sqlstate('bridge-missing-set-refused',pg_catalog.format(
    'GRANT stratum_migrator TO %I WITH SET FALSE GRANTED BY %I; SELECT app_auth_bridge.require_install_context(false)',
    session_user,session_user),'P0001');
  -- Model a failing native FK phase after elevation. The 23503 subtransaction
  -- must roll back inheritance too; this is not an executed migration failure.
  PERFORM stratum_test_lab.expect_sqlstate('bridge-native-failure-rolls-back-inheritance',pg_catalog.format(
    $sql$GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I;
      SELECT app_auth_bridge.require_install_context(true);
      INSERT INTO app_private.consent_events(user_id,purpose,notice_version,granted)
        VALUES('90000000-0000-4000-8000-000000000009','analytics','synthetic-fk-failure',false)$sql$,
    session_user,session_user),'23503');
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e) ORDER BY e.roleid,e.member,e.grantor),'[]'::jsonb)
    INTO after_edges FROM pg_catalog.pg_auth_members AS e
    WHERE e.roleid = 'stratum_migrator'::regrole OR e.member = 'stratum_migrator'::regrole;
  PERFORM stratum_test_lab.assert_true(before_edges = after_edges,'bridge-failed-cases-restore-catalog-edges');
  PERFORM app_auth_bridge.require_install_context(false);
END;
$membership$;

DO $native$
DECLARE
  has_staff boolean := pg_catalog.to_regclass('app_private.staff_mfa_verifications') IS NOT NULL;
  before_state jsonb := stratum_test_lab.snapshot();
  rollback_state text;
BEGIN
  PERFORM stratum_test_lab.assert_true(
    (pg_catalog.to_regclass('app_private.staff_auth_session_revocations') IS NOT NULL) = has_staff
    AND (pg_catalog.to_regclass('app_private.staff_identity_revocations') IS NOT NULL) = has_staff,
    'native-complete-owner-or-staff-branch');
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (
    WITH expected AS (
      SELECT * FROM (VALUES
        ('profiles','profiles_id_fkey','id',false),
        ('bootstrap_contexts','bootstrap_contexts_owner_id_fkey','owner_id',false),
        ('legal_acceptances','legal_acceptances_user_id_fkey','user_id',false),
        ('customers','customers_id_fkey','id',false),
        ('consent_events','consent_events_user_id_fkey','user_id',false),
        ('staff_invitations','staff_invitations_intended_user_id_fkey','intended_user_id',false),
        ('staff_sessions','staff_sessions_user_id_fkey','user_id',false),
        ('operation_contexts','operation_contexts_user_id_fkey','user_id',false),
        ('audit_events','audit_events_actor_id_fkey','actor_id',false),
        ('staff_auth_session_revocations','staff_auth_session_revocations_user_id_fkey','user_id',true),
        ('staff_identity_revocations','staff_identity_revocations_user_id_fkey','user_id',true),
        ('staff_mfa_verifications','staff_mfa_verifications_user_id_fkey','user_id',true)
      ) AS f(table_name,constraint_name,column_name,staff_only) WHERE NOT staff_only OR has_staff
    ), actual AS (
      SELECT c.*,t.relname,t.relowner FROM pg_catalog.pg_constraint AS c
        JOIN pg_catalog.pg_class AS t ON t.oid = c.conrelid
      WHERE c.contype = 'f' AND c.confrelid = 'auth.users'::regclass
        AND t.relnamespace = 'app_private'::regnamespace
    )
    SELECT 1 FROM expected AS e FULL JOIN actual AS a
      ON a.relname = e.table_name AND a.conname = e.constraint_name
    WHERE e.table_name IS NULL OR a.oid IS NULL OR NOT a.convalidated OR a.condeferrable OR a.condeferred
      OR a.confdeltype <> 'r' OR a.confupdtype <> 'a' OR a.confmatchtype <> 's'
      OR a.relowner <> 'stratum_migrator'::regrole OR pg_catalog.cardinality(a.conkey) <> 1
      OR pg_catalog.cardinality(a.confkey) <> 1
      OR (SELECT attname FROM pg_catalog.pg_attribute WHERE attrelid = a.conrelid AND attnum = a.conkey[1])
        IS DISTINCT FROM e.column_name
      OR (SELECT attname FROM pg_catalog.pg_attribute WHERE attrelid = a.confrelid AND attnum = a.confkey[1])
        IS DISTINCT FROM 'id'::name
      OR (SELECT count(*) FROM pg_catalog.pg_trigger AS tr
        WHERE tr.tgconstraint = a.oid AND tr.tgisinternal AND tr.tgenabled = 'O') <> 4
  ),'native-exact-validated-owned-nine-or-twelve-auth-fks');
  PERFORM stratum_test_lab.assert_true((SELECT count(*) FROM pg_catalog.pg_constraint AS c
    JOIN pg_catalog.pg_class AS t ON t.oid = c.conrelid
    WHERE c.contype = 'f' AND c.confrelid = 'auth.users'::regclass
      AND t.relnamespace = 'app_private'::regnamespace) = CASE WHEN has_staff THEN 12 ELSE 9 END,
    'native-auth-fk-count');
  PERFORM stratum_test_lab.expect_sqlstate('native-invalid-reference-immediate-even-when-deferred',
    $sql$SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO app_private.consent_events(user_id,purpose,notice_version,granted)
        VALUES('90000000-0000-4000-8000-000000000009','analytics','synthetic-fk-failure',false)$sql$,'23503');
  BEGIN
    INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
      ('90000000-0000-4000-8000-000000000001','fk-only@stratum.test.invalid',pg_catalog.clock_timestamp());
    INSERT INTO app_private.consent_events(user_id,purpose,notice_version,granted) VALUES
      ('90000000-0000-4000-8000-000000000001','analytics','synthetic-native-integrity',false);
    PERFORM stratum_test_lab.expect_sqlstate('native-referenced-auth-delete-denied',
      $sql$DELETE FROM auth.users WHERE id = '90000000-0000-4000-8000-000000000001'$sql$,'23503');
    PERFORM stratum_test_lab.expect_sqlstate('native-referenced-auth-id-update-denied',
      $sql$UPDATE auth.users SET id = '90000000-0000-4000-8000-000000000002'
        WHERE id = '90000000-0000-4000-8000-000000000001'$sql$,'23503');
    DELETE FROM app_private.consent_events WHERE user_id = '90000000-0000-4000-8000-000000000001';
    DELETE FROM auth.users WHERE id = '90000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION USING ERRCODE = 'ST001', MESSAGE = 'Rollback successful synthetic native integrity case';
  EXCEPTION WHEN SQLSTATE 'ST001' THEN
    GET STACKED DIAGNOSTICS rollback_state = RETURNED_SQLSTATE;
  END;
  PERFORM stratum_test_lab.assert_true(rollback_state = 'ST001' AND stratum_test_lab.snapshot() = before_state,
    'native-no-fixture-history-or-audit-change');
END;
$native$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
