-- SYNTHETIC CUSTOMER INSTALLATION ASSERTIONS ONLY. NEVER APPLY TO SUPABASE.
-- After the independent post-grant staff fixture, customer role0004,
-- migrations0005/0006 and grant0005. This verifies installation/denial surfaces,
-- not real signup, legal approval, onboarding, provider identity or customer concurrency.
BEGIN;
SELECT stratum_test_lab.staff_guard();
SELECT app_auth_bridge.require_install_context(false);

DO $customer_surface$
DECLARE
  routine record;
  relation record;
  caller text;
  allowed boolean;
  expected_calls oid[] := ARRAY[
    'app_private.begin_customer_operation(uuid,uuid,text,timestamptz,text,uuid,text)'::regprocedure::oid,
    'app_private.customer_read(text)'::regprocedure::oid,
    'app_private.customer_onboard(text)'::regprocedure::oid,
    'app_private.customer_profile(text)'::regprocedure::oid,
    'app_private.customer_accept_terms(text)'::regprocedure::oid,
    'app_private.customer_consent(text)'::regprocedure::oid,
    'app_private.customer_support(text)'::regprocedure::oid,
    'app_private.customer_rights(text)'::regprocedure::oid,
    'app_private.customer_revoke_all(text)'::regprocedure::oid
  ];
BEGIN
  PERFORM stratum_test_lab.assert_true(EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'stratum_customer'
      AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolbypassrls
      AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication), 'customer-role-restricted');
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = 'stratum_customer'::regrole::oid),
    'customer-role-no-membership');
  FOR routine IN SELECT p.* FROM pg_catalog.pg_proc AS p
    WHERE p.pronamespace = 'app_private'::regnamespace LOOP
    allowed := routine.oid = ANY(expected_calls);
    PERFORM stratum_test_lab.assert_true(
      pg_catalog.has_function_privilege('stratum_customer',routine.oid,'EXECUTE') = allowed
      AND NOT pg_catalog.has_function_privilege('stratum_customer',routine.oid,'EXECUTE WITH GRANT OPTION'),
      'customer-exact-call-surface-' || routine.proname);
    IF allowed THEN
      PERFORM stratum_test_lab.assert_true(routine.prosecdef
        AND routine.proowner = 'stratum_migrator'::regrole::oid
        AND routine.proconfig = ARRAY['search_path=pg_catalog']::text[],
        'customer-fixed-definer-' || routine.proname);
    END IF;
  END LOOP;
  FOREACH caller IN ARRAY ARRAY['stratum_customer','anon','authenticated','service_role'] LOOP
    PERFORM stratum_test_lab.assert_true(
      NOT pg_catalog.has_schema_privilege(caller,'auth','USAGE,CREATE')
      AND NOT pg_catalog.has_schema_privilege(caller,'app_auth_bridge','USAGE,CREATE'),
      'customer-no-auth-bridge-access-' || caller);
    FOR relation IN SELECT c.* FROM pg_catalog.pg_class AS c
      WHERE c.relnamespace = 'app_private'::regnamespace AND c.relkind IN ('r','p') LOOP
      PERFORM stratum_test_lab.assert_true(relation.relrowsecurity
        AND NOT pg_catalog.has_table_privilege(caller,relation.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        AND NOT pg_catalog.has_any_column_privilege(caller,relation.oid,'SELECT,INSERT,UPDATE,REFERENCES'),
        'customer-no-table-access-' || caller || '-' || relation.relname);
    END LOOP;
  END LOOP;
END;
$customer_surface$;

-- Actual restricted-role calls must reject absent context and leave the fixture intact.
SELECT stratum_test_lab.staff_expect_sqlstate('customer-direct-read-no-context',
  'SET LOCAL ROLE stratum_customer; SELECT app_private.customer_read(''{}'')', 'P0001');
SELECT stratum_test_lab.staff_expect_sqlstate('customer-direct-onboard-no-context',
  'SET LOCAL ROLE stratum_customer; SELECT app_private.customer_onboard(''{}'')', 'P0001');
SELECT stratum_test_lab.staff_expect_sqlstate('customer-direct-support-no-context',
  'SET LOCAL ROLE stratum_customer; SELECT app_private.customer_support(''{}'')', 'P0001');
SELECT stratum_test_lab.staff_expect_sqlstate('customer-private-table-denied',
  'SET LOCAL ROLE stratum_customer; SELECT * FROM app_private.customers', '42501');
SELECT stratum_test_lab.staff_expect_sqlstate('customer-auth-users-denied',
  'SET LOCAL ROLE stratum_customer; SELECT * FROM auth.users', '42501');
SELECT stratum_test_lab.staff_expect_sqlstate('customer-staff-call-denied',
  'SET LOCAL ROLE stratum_customer; SELECT app_private.staff_list_sessions()', '42501');
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
