-- SYNTHETIC COMPLETED-REFUND BOUNDARIES ONLY. NEVER APPLY TO SUPABASE.
-- Run after0067 in the owned source-installation harness. No real customer or money is used.
-- Exercises native admission/lookup denials and exact ACLs without bypassing payment/policy guards.
-- Does not execute a completed-refund COMMIT against a paid native fixture.
BEGIN;
SELECT stratum_test_lab.staff_guard();
DO $refund_boundaries$
DECLARE caller text; routine record; allowed boolean; initial_state jsonb;
BEGIN
  initial_state:=stratum_test_lab.staff_snapshot();
  FOREACH caller IN ARRAY ARRAY['anon','authenticated','service_role','stratum_payment_customer',
    'stratum_paystack_checkout','stratum_paystack_webhook','stratum_billing'] LOOP
    PERFORM stratum_test_lab.assert_true(
      NOT has_table_privilege(caller,'app_private.billing_resolutions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege(caller,'app_private.billing_resolutions','SELECT,INSERT,UPDATE,REFERENCES'),
      'refund-no-direct-ledger-'||caller);
      -- The one fixed reader/writer are the complete billing capability surface.
      FOR routine IN SELECT p.* FROM pg_proc p WHERE p.pronamespace='app_private'::regnamespace
        AND p.proname IN('billing_change','billing_read','billing_before_completed_refund',
          'validate_billing_resolution','validate_billing_resolution_before_completed',
          'billing_record_projection','billing_record_before_completed_refund',
          'payment_owned_projection','payment_owned_before_completed_refund',
          'billing_sheet_source','billing_sheet_before_completed_refund',
          'billing_sheet_reporting_source','billing_reporting_before_completed_refund') LOOP
        allowed:=caller='stratum_billing' AND routine.proname IN('billing_change','billing_read');
        PERFORM stratum_test_lab.assert_true(
          has_function_privilege(caller,routine.oid,'EXECUTE')=allowed
          AND NOT has_function_privilege(caller,routine.oid,'EXECUTE WITH GRANT OPTION'),
          'refund-exact-call-'||caller||'-'||routine.proname);
      END LOOP;
  END LOOP;
  PERFORM stratum_test_lab.staff_expect_sqlstate('refund-direct-write-denied',
    'SET LOCAL ROLE stratum_billing; UPDATE app_private.billing_resolutions SET version=4 WHERE false');
  PERFORM stratum_test_lab.staff_expect_sqlstate('refund-unadmitted-handle-denied',
    $sql$SET LOCAL ROLE stratum_billing; SELECT app_private.billing_change(repeat('a',64),
      '00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',
      '{"kind":"record_completed_refund","reference":"pay_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',
      '60000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','reviewed_explicit_calendar_month')$sql$);
  PERFORM stratum_test_lab.staff_expect_sqlstate('refund-viewer-denied',
    $sql$SET LOCAL ROLE stratum_billing; SELECT app_private.billing_change(repeat('e',64),
      '00000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003',
      '{"kind":"record_completed_refund","reference":"pay_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',
      '60000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','reviewed_explicit_calendar_month')$sql$);
  PERFORM stratum_test_lab.staff_expect_sqlstate('refund-wrong-session-denied',
    $sql$SET LOCAL ROLE stratum_billing; SELECT app_private.billing_change(repeat('d',64),
      '00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001',
      '{"kind":"record_completed_refund","reference":"pay_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',
      '60000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','reviewed_explicit_calendar_month')$sql$);
  PERFORM stratum_test_lab.staff_expect_sqlstate('refund-no-retained-payment-denied',
    $sql$SET LOCAL ROLE stratum_billing; SELECT app_private.billing_change(repeat('d',64),
      '00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',
      '{"kind":"record_completed_refund","reference":"pay_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',
      '60000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','reviewed_explicit_calendar_month')$sql$);
  PERFORM stratum_test_lab.staff_expect_sqlstate('refund-provider-role-denied',
    $sql$SET LOCAL ROLE stratum_paystack_webhook; SELECT app_private.billing_change(repeat('d',64),
      '00000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',
      '{"kind":"record_completed_refund"}',NULL,NULL,'reviewed_explicit_calendar_month')$sql$);
  PERFORM stratum_test_lab.assert_true(app_private.payment_owned_projection('ffffffff-ffff-4fff-8fff-ffffffffffff') IS NULL,
    'refund-no-guessed-customer-receipt');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.staff_snapshot()=initial_state
    AND NOT EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE version=4),
    'refund-denials-preserve-original-history');
END;
$refund_boundaries$;
COMMIT;
