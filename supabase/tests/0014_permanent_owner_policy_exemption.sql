-- SYNTHETIC ONLY. Run in the existing disposable loopback harness, never hosted.
-- Requires the owner fixture/assertions, staff authorization and forward0068.
-- Rolls back all fixture changes; no real identity or legal assent is supplied.
DO $guard$
BEGIN
  IF session_user <> 'stratum_test_operator'
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
    OR NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only) THEN
    RAISE EXCEPTION 'Owner exemption assertions require the owned synthetic cluster';
  END IF;
END;
$guard$;
BEGIN;
DELETE FROM app_private.legal_acceptances
  WHERE user_id IN ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003');
SET LOCAL ROLE stratum_migrator;
SELECT app_private.operator_establish_owner(
  '00000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001',
  'Synthetic exempt owner', 'SYNTHETIC-OWNER-EXEMPTION');
RESET ROLE;
SELECT stratum_test_lab.assert_true(
  app_private.require_live_staff_identity('00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001') = '10000000-0000-4000-8000-000000000001',
  'registered owner is admitted without policy assent');
SELECT stratum_test_lab.assert_true(NOT EXISTS (
  SELECT 1 FROM app_private.legal_acceptances WHERE user_id='00000000-0000-4000-8000-000000000001'),
  'owner bootstrap never inserts artificial assent');
SELECT stratum_test_lab.expect_sqlstate('ordinary staff still require policy',
  $$SELECT app_private.require_live_staff_identity('00000000-0000-4000-8000-000000000003',
    '20000000-0000-4000-8000-000000000003')$$, '42501');
UPDATE auth.sessions SET aal='aal1' WHERE id='20000000-0000-4000-8000-000000000001';
SELECT stratum_test_lab.expect_sqlstate('owner still requires MFA',
  $$SELECT app_private.require_live_staff_identity('00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001')$$, '42501');
UPDATE auth.sessions SET aal='aal2' WHERE id='20000000-0000-4000-8000-000000000001';
UPDATE auth.users SET banned_until=clock_timestamp()+interval '1 day'
  WHERE id='00000000-0000-4000-8000-000000000001';
SELECT stratum_test_lab.expect_sqlstate('banned owner remains denied',
  $$SELECT app_private.require_live_staff_identity('00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001')$$, '42501');
SELECT stratum_test_lab.assert_true(NOT has_function_privilege('authenticated',
  'app_private.operator_establish_owner(uuid,uuid,text,text)','EXECUTE'),
  'public authenticated users still cannot bootstrap');
ROLLBACK;
