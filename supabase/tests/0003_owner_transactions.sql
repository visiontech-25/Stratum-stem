-- SYNTHETIC TRANSACTION CAMPAIGN ONLY. NEVER APPLY TO A HOSTED DATABASE.
-- Pass this file as the separate --cases input to the app-owned disposable
-- PostgreSQL harness, not as a migration or ordered --sql input. All identities
-- and review references below are fictitious. Each section runs in a fresh clone
-- of the guarded synthetic fixture; the JavaScript runner owns BEGIN/COMMIT,
-- rollback, verified clients and observed advisory-lock concurrency.
-- No production guard is disabled, and nested exception tests do not stand in
-- for the actual outer-COMMIT failures exercised here.

-- harness: snapshot
SELECT stratum_test_lab.snapshot() AS state
FROM (SELECT stratum_test_lab.assert_true(
  session_user = 'stratum_test_operator'
    AND inet_server_addr() IS NOT DISTINCT FROM '127.0.0.1'::inet
    AND EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only),
  'transaction campaign requires the owned synthetic loopback cluster')) AS guarded;

-- harness: owner-state
SELECT
  (SELECT owner_id::text FROM app_private.permanent_owner WHERE singleton) AS owner_id,
  (SELECT count(*)::integer FROM app_private.permanent_owner) AS registry_count,
  (SELECT count(*)::integer FROM app_private.profiles WHERE role = 'superuser') AS superuser_count,
  EXISTS (SELECT 1 FROM app_private.permanent_owner AS o
    JOIN app_private.profiles AS p ON p.id = o.owner_id
    JOIN auth.users AS u ON u.id = p.id
    WHERE o.singleton AND p.is_active AND p.role = 'superuser'
      AND p.membership_kind = 'cofounder') AS owner_valid,
  (SELECT closed FROM app_private.bootstrap_state WHERE singleton) AS closed,
  (SELECT count(*)::integer FROM app_private.bootstrap_contexts) AS context_count,
  (SELECT count(*)::integer FROM app_private.audit_events
    WHERE operation = 'owner.bootstrap' AND outcome = 'committed') AS bootstrap_audit_count;

-- harness: backend
SELECT pg_catalog.pg_backend_pid() AS pid;

-- harness: blocked-by
-- Positional parameters are the harness-observed waiter PID and holder PID.
SELECT $2::integer = ANY(pg_catalog.pg_blocking_pids($1::integer))
  AND EXISTS (SELECT 1 FROM pg_catalog.pg_locks AS l
    WHERE l.pid = $1::integer AND l.locktype = 'advisory' AND NOT l.granted
      AND l.classid = 1937011316::oid AND l.objid = 1::oid AND l.objsubid = 2)
  AS blocked;

-- harness: lock
SELECT pg_catalog.pg_advisory_xact_lock(1937011316, 1);

-- harness: establish-a
SELECT app_private.operator_establish_owner(
  '00000000-0000-4000-8000-000000000001'::uuid,
  '20000000-0000-4000-8000-000000000001'::uuid,
  'Synthetic transaction owner A', 'SYNTHETIC-TRANSACTION-A') AS owner_id;

-- harness: establish-b
SELECT app_private.operator_establish_owner(
  '00000000-0000-4000-8000-000000000002'::uuid,
  '20000000-0000-4000-8000-000000000002'::uuid,
  'Synthetic transaction owner B', 'SYNTHETIC-TRANSACTION-B') AS owner_id;

-- harness: deferred-context
-- This insert is permitted to the disposable infrastructure operator. The
-- DEFERRABLE INITIALLY DEFERRED context constraint rejects its surviving row
-- at the runner's real outer COMMIT, both before and after a valid ceremony.
INSERT INTO app_private.bootstrap_contexts (transaction_id, backend_pid, owner_id)
VALUES (pg_catalog.txid_current(), pg_catalog.pg_backend_pid(),
  '00000000-0000-4000-8000-000000000001'::uuid);

-- harness: deferred-profile
-- A current matching context permits the initial promotion. Remove that context
-- but deliberately leave bootstrap open: setup succeeds; outer COMMIT must fail.
INSERT INTO app_private.bootstrap_contexts (transaction_id, backend_pid, owner_id)
VALUES (pg_catalog.txid_current(), pg_catalog.pg_backend_pid(),
  '00000000-0000-4000-8000-000000000001'::uuid);
UPDATE app_private.profiles SET role = 'superuser', membership_kind = 'cofounder', is_active = true
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;
DELETE FROM app_private.bootstrap_contexts
WHERE transaction_id = pg_catalog.txid_current() AND backend_pid = pg_catalog.pg_backend_pid();

-- harness: deferred-registry
-- The matching context and promoted profile satisfy immediate registry guards.
-- Deliberately omit bootstrap closure; deferred invariants must reject COMMIT.
INSERT INTO app_private.bootstrap_contexts (transaction_id, backend_pid, owner_id)
VALUES (pg_catalog.txid_current(), pg_catalog.pg_backend_pid(),
  '00000000-0000-4000-8000-000000000001'::uuid);
UPDATE app_private.profiles SET role = 'superuser', membership_kind = 'cofounder', is_active = true
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;
INSERT INTO app_private.permanent_owner (singleton, owner_id)
VALUES (true, '00000000-0000-4000-8000-000000000001'::uuid);
DELETE FROM app_private.bootstrap_contexts
WHERE transaction_id = pg_catalog.txid_current() AND backend_pid = pg_catalog.pg_backend_pid();

-- harness: wrong-transaction
INSERT INTO app_private.bootstrap_contexts (transaction_id, backend_pid, owner_id)
VALUES (pg_catalog.txid_current() + 1, pg_catalog.pg_backend_pid(),
  '00000000-0000-4000-8000-000000000001'::uuid);
UPDATE app_private.profiles SET role = 'superuser', membership_kind = 'cofounder', is_active = true
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;

-- harness: wrong-backend
INSERT INTO app_private.bootstrap_contexts (transaction_id, backend_pid, owner_id)
VALUES (pg_catalog.txid_current(), -1,
  '00000000-0000-4000-8000-000000000001'::uuid);
UPDATE app_private.profiles SET role = 'superuser', membership_kind = 'cofounder', is_active = true
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;

-- harness: direct-superuser
UPDATE app_private.profiles SET role = 'superuser', membership_kind = 'cofounder', is_active = true
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;

-- harness: direct-registry
INSERT INTO app_private.permanent_owner (singleton, owner_id)
VALUES (true, '00000000-0000-4000-8000-000000000001'::uuid);

-- harness: direct-closure
UPDATE app_private.bootstrap_state SET closed = true, closed_at = pg_catalog.clock_timestamp()
WHERE singleton;

-- harness: spoof-context
-- The runner actually SET LOCAL ROLEs each fixed public/runtime/bootstrap role.
-- Caller-selected JWT/GUC assertions cannot grant table/context write access.
SELECT pg_catalog.set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000001","aal":"aal2","role":"superuser"}', true);
SELECT pg_catalog.set_config('app_private.user_id', '00000000-0000-4000-8000-000000000001', true);
INSERT INTO app_private.bootstrap_contexts (transaction_id, backend_pid, owner_id)
VALUES (pg_catalog.txid_current(), pg_catalog.pg_backend_pid(),
  '00000000-0000-4000-8000-000000000001'::uuid);

-- harness: audit-failure
-- LAB ONLY. Transaction rollback must remove both this constraint and all
-- attempted ceremony changes. Never weaken the application's required audit.
ALTER TABLE app_private.audit_events ADD CONSTRAINT synthetic_transaction_reject_audit
CHECK (operation <> 'owner.bootstrap');

-- harness: audit-constraint-absent
SELECT NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
  WHERE conrelid = 'app_private.audit_events'::regclass
    AND conname = 'synthetic_transaction_reject_audit') AS absent;

-- harness: expire-during-wait
-- The runner observes the waiter blocked before this committed mutation. Expiry
-- is after the invocation began and before its lock becomes available.
UPDATE auth.sessions SET not_after = pg_catalog.clock_timestamp()
WHERE id = '20000000-0000-4000-8000-000000000001'::uuid;

-- harness: recovery
-- Infrastructure-only synthetic credential recovery retains the exact Auth UUID.
-- Changing display fields or expiring Auth sessions cannot replace/demote owner.
UPDATE auth.users SET email = 'recovered-owner-a@stratum.test.invalid', banned_until = NULL
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;
UPDATE auth.sessions SET not_after = pg_catalog.clock_timestamp() - interval '1 second'
WHERE user_id = '00000000-0000-4000-8000-000000000001'::uuid;
UPDATE app_private.profiles SET display_title = 'Synthetic recovered profile'
WHERE id = '00000000-0000-4000-8000-000000000001'::uuid;
SET CONSTRAINTS ALL IMMEDIATE;
