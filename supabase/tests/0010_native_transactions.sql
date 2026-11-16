-- SYNTHETIC NATIVE-FK CAMPAIGN ONLY. NEVER APPLY TO A HOSTED DATABASE.
-- NOT RUN. Distinct --cases input with explicit --campaign native, never --sql.
-- Independent OWNER branch: fixture, roles, bridge, storage, owner guards,
-- bootstrap installer, owner seed, owner assertions and bridge assertions.
-- Each case uses a fresh database clone. Memberships remain CLUSTER GLOBAL.
-- Dedicated IDs below are fictitious and never identify the permanent owner.

-- harness: guard
DO $guard$
BEGIN
  IF session_user <> 'stratum_test_operator' OR current_user <> session_user
    OR pg_catalog.inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only)
    OR pg_catalog.to_regclass('app_private.staff_mfa_verifications') IS NOT NULL
    OR EXISTS (SELECT 1 FROM app_private.permanent_owner)
    OR NOT EXISTS (SELECT 1 FROM app_private.bootstrap_state WHERE singleton AND NOT closed)
    OR NOT EXISTS (SELECT 1 FROM auth.users WHERE id = '00000000-0000-4000-8000-000000000001')
    OR (SELECT count(*) FROM pg_catalog.pg_constraint AS c
      JOIN pg_catalog.pg_class AS t ON t.oid = c.conrelid
      WHERE c.contype = 'f' AND c.confrelid = 'auth.users'::regclass
        AND t.relnamespace = 'app_private'::regnamespace
        AND t.relname <> 'native_install_probe') <> 9 THEN
    RAISE EXCEPTION 'Native campaign requires the isolated open owner fixture';
  END IF;
END;
$guard$;
SELECT app_auth_bridge.require_install_context(false);

-- harness: snapshot
-- Replace only the two intentional target projections; retain every other
-- owner fixture projection, including Auth sessions/factors/challenges/history.
SELECT stratum_test_lab.snapshot() || pg_catalog.jsonb_build_object(
  'auth_users',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(u) ORDER BY u.id)
    FROM auth.users AS u WHERE u.id NOT IN (
      '90000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000002')),
  'consent',(SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c) ORDER BY c.id)
    FROM app_private.consent_events AS c
    WHERE c.id <> '91000000-0000-4000-8000-000000000001')
) AS state;

-- harness: memberships
SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(e)
  ORDER BY e.roleid,e.member,e.grantor),'[]'::jsonb) AS state
FROM pg_catalog.pg_auth_members AS e
WHERE e.roleid = 'stratum_migrator'::regrole OR e.member = 'stratum_migrator'::regrole;

-- harness: backend
SELECT pg_catalog.pg_backend_pid() AS pid;

-- harness: blocked-by
-- Both backend identity and the SAME transaction ID must match. An advisory
-- lock, elapsed time, or merely an unsettled promise is not native FK evidence.
SELECT EXISTS (
  SELECT 1 FROM pg_catalog.pg_locks AS waiting
    JOIN pg_catalog.pg_locks AS holding
      ON holding.locktype = waiting.locktype
        AND holding.transactionid = waiting.transactionid
    JOIN pg_catalog.pg_stat_activity AS activity ON activity.pid = waiting.pid
  WHERE waiting.pid = $1::integer AND holding.pid = $2::integer
    AND waiting.locktype = 'transactionid'
    AND waiting.mode = 'ShareLock' AND NOT waiting.granted
    AND holding.mode = 'ExclusiveLock' AND holding.granted
    AND activity.datname = pg_catalog.current_database()
    AND activity.wait_event_type = 'Lock' AND activity.wait_event = 'transactionid'
    AND $2::integer = ANY(pg_catalog.pg_blocking_pids($1::integer))
) AS blocked;

-- harness: seed
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
  ('90000000-0000-4000-8000-000000000001','native-only@stratum.test.invalid',pg_catalog.clock_timestamp());

-- harness: target-state
SELECT pg_catalog.jsonb_build_object(
  'old_user',(SELECT count(*) FROM auth.users WHERE id = '90000000-0000-4000-8000-000000000001'),
  'new_user',(SELECT count(*) FROM auth.users WHERE id = '90000000-0000-4000-8000-000000000002'),
  'references',(SELECT count(*) FROM app_private.consent_events WHERE id = '91000000-0000-4000-8000-000000000001')
) AS state;

-- harness: insert-reference
INSERT INTO app_private.consent_events(id,user_id,purpose,notice_version,granted) VALUES
  ('91000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001',
    'analytics','synthetic-native-overlap',false);

-- harness: delete-user
DELETE FROM auth.users WHERE id = '90000000-0000-4000-8000-000000000001';

-- harness: update-user
UPDATE auth.users SET id = '90000000-0000-4000-8000-000000000002'
WHERE id = '90000000-0000-4000-8000-000000000001';

-- harness: install-table
CREATE TABLE app_private.native_install_probe (user_id uuid PRIMARY KEY);
INSERT INTO app_private.native_install_probe(user_id) VALUES ('00000000-0000-4000-8000-000000000001');

-- harness: install-invalid-table
CREATE TABLE app_private.native_install_probe (user_id uuid PRIMARY KEY);
INSERT INTO app_private.native_install_probe(user_id) VALUES ('90000000-0000-4000-8000-000000000009');

-- harness: inherit-on
DO $membership$
BEGIN
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I',session_user,session_user);
END;
$membership$;

-- harness: inherit-off
DO $membership$
BEGIN
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT FALSE GRANTED BY %I',session_user,session_user);
END;
$membership$;

-- harness: context-on
SELECT app_auth_bridge.require_install_context(true);

-- harness: context-off
SELECT app_auth_bridge.require_install_context(false);

-- harness: install-native-fk
ALTER TABLE app_private.native_install_probe
  ADD CONSTRAINT native_install_probe_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;

-- harness: probe-state
SELECT (SELECT pg_catalog.jsonb_build_object(
  'migrator_owned',t.relkind = 'r' AND t.relowner = 'stratum_migrator'::regrole,
  'native_validated',c.contype = 'f' AND c.convalidated AND c.confmatchtype = 's'
    AND (SELECT count(*) FROM pg_catalog.pg_trigger AS tr
      WHERE tr.tgconstraint = c.oid AND tr.tgisinternal AND tr.tgenabled = 'O') = 4,
  'nondeferrable',NOT c.condeferrable AND NOT c.condeferred,
  'delete_restrict',c.confdeltype = 'r',
  'update_no_action',c.confupdtype = 'a',
  'key_matches',c.confrelid = 'auth.users'::regclass
    AND pg_catalog.cardinality(c.conkey) = 1 AND pg_catalog.cardinality(c.confkey) = 1
    AND (SELECT a.attname FROM pg_catalog.pg_attribute AS a
      WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1]) = 'user_id'
    AND (SELECT a.attname FROM pg_catalog.pg_attribute AS a
      WHERE a.attrelid = c.confrelid AND a.attnum = c.confkey[1]) = 'id'
) FROM pg_catalog.pg_class AS t
  LEFT JOIN pg_catalog.pg_constraint AS c ON c.conrelid = t.oid
    AND c.conname = 'native_install_probe_user_id_fkey'
WHERE t.oid = pg_catalog.to_regclass('app_private.native_install_probe')) AS state;
