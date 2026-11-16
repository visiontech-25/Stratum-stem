-- SYNTHETIC FULL INSTALLATION ASSERTIONS ONLY. NEVER APPLY TO SUPABASE.
-- After every source migration/permission in reviewed prerequisite order.
-- Checks native RLS/IoT capability/public waiting behavior without broker access.
-- Does not prove live publication, configured projects, provider identity or telemetry races.
BEGIN;
SELECT stratum_test_lab.staff_guard();
SELECT app_auth_bridge.require_install_context(false);
DO $platform_surface$
DECLARE
  relation record;
  routine record;
  caller text;
  allowed boolean;
  reply_a jsonb;
  reply_b jsonb;
  published jsonb;
BEGIN
  FOR relation IN SELECT c.* FROM pg_catalog.pg_class AS c
    WHERE c.relnamespace = 'app_private'::regnamespace AND c.relkind IN ('r','p') LOOP
    PERFORM stratum_test_lab.assert_true(relation.relrowsecurity
      AND relation.relowner = 'stratum_migrator'::regrole::oid,
      'platform-private-rls-owner-' || relation.relname);
    FOREACH caller IN ARRAY ARRAY['anon','authenticated','service_role','stratum_iot_admin','stratum_iot_reader'] LOOP
      PERFORM stratum_test_lab.assert_true(
        NOT pg_catalog.has_table_privilege(caller,relation.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        AND NOT pg_catalog.has_any_column_privilege(caller,relation.oid,'SELECT,INSERT,UPDATE,REFERENCES'),
        'platform-no-direct-table-' || caller || '-' || relation.relname);
    END LOOP;
  END LOOP;
  FOREACH caller IN ARRAY ARRAY['stratum_iot_admin','stratum_iot_reader'] LOOP
    PERFORM stratum_test_lab.assert_true(EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = caller
        AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolbypassrls
        AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication),
      'platform-iot-role-' || caller);
    PERFORM stratum_test_lab.assert_true(
      NOT pg_catalog.has_schema_privilege(caller,'auth','USAGE,CREATE')
      AND NOT pg_catalog.has_schema_privilege(caller,'app_auth_bridge','USAGE,CREATE'),
      'platform-iot-no-auth-' || caller);
    FOR routine IN SELECT p.* FROM pg_catalog.pg_proc AS p
      WHERE p.pronamespace = 'app_private'::regnamespace LOOP
      allowed := CASE caller WHEN 'stratum_iot_admin' THEN routine.oid IN (
        'app_private.iot_admin_read(text,uuid,uuid,uuid)'::regprocedure::oid,
        'app_private.iot_admin_change(text,uuid,uuid,jsonb,uuid,uuid)'::regprocedure::oid)
      ELSE routine.oid IN (
        'app_private.iot_live_claim(text)'::regprocedure::oid,
        'app_private.iot_live_record(text,uuid,integer,jsonb)'::regprocedure::oid) END;
      PERFORM stratum_test_lab.assert_true(
        pg_catalog.has_function_privilege(caller,routine.oid,'EXECUTE') = allowed
        AND NOT pg_catalog.has_function_privilege(caller,routine.oid,'EXECUTE WITH GRANT OPTION'),
        'platform-iot-exact-call-' || caller || '-' || routine.proname);
    END LOOP;
  END LOOP;
  SET LOCAL ROLE stratum_iot_reader;
  reply_a := app_private.iot_live_claim('synthetic-project-a');
  reply_b := app_private.iot_live_claim('synthetic-project-b');
  RESET ROLE;
  PERFORM stratum_test_lab.assert_true(
    reply_a = '{"state":"waiting","slug":"synthetic-project-a"}'::jsonb
    AND reply_b = '{"state":"waiting","slug":"synthetic-project-b"}'::jsonb,
    'platform-multiple-unconfigured-projects-wait');
  SET LOCAL ROLE anon;
  published := public.read_published_content('portfolio');
  RESET ROLE;
  PERFORM stratum_test_lab.assert_true(published = '[]'::jsonb,
    'platform-public-empty-portfolio-no-private-fields');
  PERFORM stratum_test_lab.assert_true(NOT EXISTS (SELECT 1 FROM app_private.iot_acquisition_budget)
    AND NOT EXISTS (SELECT 1 FROM app_private.iot_connections),
    'platform-waiting-does-not-claim-or-invent-projects');
END;
$platform_surface$;
SELECT stratum_test_lab.staff_expect_sqlstate('platform-public-iot-claim-denied',
  'SET LOCAL ROLE anon; SELECT app_private.iot_live_claim(''synthetic-project-a'')', '42501');
SELECT stratum_test_lab.staff_expect_sqlstate('platform-reader-admin-call-denied',
  'SET LOCAL ROLE stratum_iot_reader; SELECT app_private.iot_admin_read(NULL,NULL,NULL,NULL)', '42501');
SELECT stratum_test_lab.staff_expect_sqlstate('platform-admin-reader-call-denied',
  'SET LOCAL ROLE stratum_iot_admin; SELECT app_private.iot_live_claim(''synthetic-project-a'')', '42501');
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
