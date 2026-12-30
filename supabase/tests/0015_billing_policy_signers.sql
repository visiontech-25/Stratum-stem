-- SYNTHETIC ONLY. After 0069 in the disposable staff fixture, never on Supabase.
-- Force each deferred audit check before moving to the next version, then roll back.
BEGIN;
SELECT stratum_test_lab.staff_guard();
DO $signers$
DECLARE
  step record; staff app_private.staff_sessions; challenge uuid; command jsonb;
  reply jsonb; denied boolean; expected_till text;
  fields jsonb := '{"manualEnabled":true,"paystackEnabled":false,"renewalEnabled":false,
    "policy":{"version":"synthetic-only","timezone":"Africa/Nairobi","dueMinutes":30,
    "tillNumber":"00000","instructions":"Synthetic only","periodPolicy":"Synthetic only",
    "refundPolicy":"Synthetic only","lateTransferPolicy":"Synthetic only",
    "noticePreferencePolicy":"Synthetic only","reviewReference":"SYNTHETIC-ONLY",
    "periodRule":"reviewed_explicit_calendar_month","receiptDelivery":"account_only"}}';
BEGIN
  PERFORM stratum_test_lab.assert_true(NOT has_function_privilege('stratum_billing',
    'app_private.billing_before_signers_read(text,uuid,uuid,jsonb)','EXECUTE'),
    'billing callers use the guarded policy projection only');
  FOR step IN SELECT * FROM (VALUES
    ('owner-current',     'policy_save',     0, true),
    ('owner-current',     'policy_approve',  1, false),
    ('cofounder-current', 'policy_approve',  1, true),
    ('cofounder-current', 'policy_publish',  2, false),
    ('owner-current',     'policy_publish',  2, true),
    ('cofounder-current', 'policy_save',     3, true),
    ('cofounder-current', 'policy_approve',  4, false),
    ('cofounder-current', 'policy_withdraw', 4, false),
    ('owner-current',     'policy_withdraw', 4, true)
  ) AS cases(fixture, action, prior, allowed) LOOP
    SELECT s.* INTO STRICT staff FROM stratum_test_lab.staff_fixture_sessions f
      JOIN app_private.staff_sessions s ON s.id=f.session_id WHERE f.fixture_name=step.fixture;
    challenge:=gen_random_uuid();
    PERFORM stratum_test_lab.staff_prepare_challenge(step.fixture,challenge);
    command:=jsonb_build_object('kind',step.action,'version',step.prior);
    IF step.action='policy_save' THEN
      IF step.prior=3 THEN
        fields:=jsonb_set(fields,'{policy}',fields->'policy'||
          '{"version":"synthetic-draft","reviewReference":"SYNTHETIC-DRAFT","tillNumber":"00001"}'::jsonb);
      END IF;
      command:=command||jsonb_build_object('fields',fields);
    END IF;
    denied:=false;
    SET LOCAL ROLE stratum_billing;
    BEGIN
      reply:=app_private.billing_change(staff.handle_digest,staff.user_id,staff.auth_session_id,
        command,challenge,staff.auth_factor_id,'reviewed_explicit_calendar_month');
      SET CONSTRAINTS ALL IMMEDIATE;
      SET CONSTRAINTS ALL DEFERRED;
    EXCEPTION WHEN insufficient_privilege THEN
      IF step.allowed THEN RAISE; END IF;
      denied:=true;
    END;
    RESET ROLE;
    PERFORM stratum_test_lab.assert_true(denied=NOT step.allowed AND
      (denied OR reply->>'state'='committed'), 'policy signer: '||step.action||' '||step.fixture);
    SET LOCAL ROLE stratum_billing;
    reply:=app_private.billing_read(staff.handle_digest,staff.user_id,staff.auth_session_id,'{"kind":"policy_current"}');
    RESET ROLE;
    expected_till:=CASE WHEN step.prior+step.allowed::integer IN (3,4) THEN '00000' END;
    PERFORM stratum_test_lab.assert_true(reply->>'state'='policy'
      AND (reply#>>'{security,owner}')::boolean=(step.fixture='owner-current')
      AND jsonb_array_length(reply#>'{security,history}')=step.prior+step.allowed::integer
      AND reply#>>'{security,activeTill}' IS NOT DISTINCT FROM expected_till
      AND reply#>>'{security,history,0,till}'=CASE WHEN step.prior+step.allowed::integer=4 THEN '00001' ELSE '00000' END,
      'published selection and immutable policy history');
  END LOOP;
END;
$signers$;
ROLLBACK;
