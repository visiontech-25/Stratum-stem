-- M1 operator-owned Auth read bridge and install preconditions. PostgreSQL 16+.
-- LOCAL AUTHORING ONLY: NOT RUN or independently reviewed. Fresh install only.
-- Apply after permissions/0001_roles.sql, before either table migration.
-- Never expose app_auth_bridge through the Data API. No LOGIN/credential is created.
-- Native FKs still reference auth.users; views are NOT referential-integrity substitutes.
BEGIN;
DO $operator$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000
    OR current_user <> session_user
    OR (session_user <> 'postgres' AND NOT (
      session_user = 'stratum_test_operator'
      AND pg_catalog.inet_server_addr() = '127.0.0.1'::inet
      AND pg_catalog.to_regclass('stratum_test_lab.marker') IS NOT NULL
    )) THEN
    RAISE EXCEPTION 'Auth bridge requires the reviewed PostgreSQL 16+ operator';
  END IF;
END;
$operator$;
CREATE SCHEMA app_auth_bridge AUTHORIZATION CURRENT_USER;
REVOKE ALL ON SCHEMA app_auth_bridge FROM PUBLIC, anon, authenticated, service_role,
  stratum_admin, stratum_ingest, stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;
ALTER DEFAULT PRIVILEGES IN SCHEMA app_auth_bridge
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA app_auth_bridge
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

-- SECURITY INVOKER: this validates the operator's OWN effective Auth rights, never
-- lends them to a caller. The boolean checks the expected transactional membership
-- state; it does not change grants. No caller-controlled SQL or identity setting.
CREATE FUNCTION app_auth_bridge.require_install_context(p_inherit boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $function$
DECLARE
  operator_id oid;
  migrator_id oid := 'stratum_migrator'::regrole::oid;
  lab boolean := session_user = 'stratum_test_operator';
  expected_owner oid;
  relation record;
  field record;
  caller text;
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000
    OR current_user <> session_user OR p_inherit IS NULL
    OR session_user NOT IN ('postgres','stratum_test_operator') THEN
    RAISE EXCEPTION 'Install requires the reviewed PostgreSQL 16+ operator';
  END IF;
  SELECT oid INTO operator_id FROM pg_catalog.pg_roles WHERE rolname = session_user;
  IF lab THEN
    IF pg_catalog.inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
      OR pg_catalog.to_regclass('stratum_test_lab.marker') IS NULL THEN
      RAISE EXCEPTION 'Synthetic install requires the isolated loopback marker';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only) THEN
      RAISE EXCEPTION 'Synthetic install marker is invalid';
    END IF;
    expected_owner := operator_id;
  ELSE
    -- Ownership and shape are necessary catalog checks, NOT independent provider,
    -- session-issuance or MFA provenance evidence. Provider approval remains separate.
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace
        WHERE nspname = 'auth' AND nspowner = 'supabase_admin'::regrole::oid) THEN
      RAISE EXCEPTION 'Unexpected hosted Auth schema owner';
    END IF;
    expected_owner := 'supabase_auth_admin'::regrole::oid;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace
      WHERE nspname = 'app_private' AND nspowner = migrator_id)
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace
      WHERE nspname = 'app_auth_bridge' AND nspowner = operator_id) THEN
    RAISE EXCEPTION 'Unexpected private or Auth bridge schema owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid = migrator_id
      AND (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole
        OR rolreplication OR rolbypassrls))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = migrator_id)
    OR (SELECT count(*) FROM pg_catalog.pg_auth_members WHERE roleid = migrator_id) NOT IN (1,2)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members AS edge WHERE edge.roleid = migrator_id
      AND NOT (edge.member = operator_id AND (
        (edge.grantor = operator_id AND edge.set_option
          AND edge.inherit_option = p_inherit)
        -- PG16+ non-superuser CREATE ROLE adds an inert bootstrap-superuser grant.
        -- The creator cannot revoke that edge. Accept ONLY this exact inert edge;
        -- it must never supply SET/inheritance or belong to another principal.
        OR (edge.grantor = 10 AND edge.admin_option AND NOT edge.set_option
          AND NOT edge.inherit_option AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_roles WHERE oid = 10 AND rolsuper)))))
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members
      WHERE roleid = migrator_id AND member = operator_id AND grantor = operator_id
        AND set_option AND inherit_option = p_inherit) THEN
    -- Do not silently repair an alternate/active grantor edge. An existing
    -- foundation with other edges needs separately reviewed reconciliation.
    RAISE EXCEPTION 'Unexpected migrator role or exact operator membership edge';
  END IF;
  IF NOT pg_catalog.has_schema_privilege(session_user, 'auth', 'USAGE') THEN
    RAISE EXCEPTION 'Operator lacks effective Auth schema USAGE';
  END IF;
  IF NOT pg_catalog.has_column_privilege(session_user, 'auth.users', 'id', 'REFERENCES') THEN
    RAISE EXCEPTION 'Operator lacks effective Auth identity REFERENCES';
  END IF;
  FOR relation IN
    SELECT c.* FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'auth' AND c.relname IN ('users','sessions','mfa_factors','mfa_challenges')
  LOOP
    IF relation.relkind <> 'r' OR relation.relispartition OR relation.relowner <> expected_owner
      OR EXISTS (SELECT 1 FROM pg_catalog.pg_inherits
        WHERE inhrelid = relation.oid OR inhparent = relation.oid) THEN
      RAISE EXCEPTION 'Unexpected Auth relation ownership or kind';
    END IF;
    -- An ordinary SELECT grant does not guarantee unfiltered RLS visibility.
    IF relation.relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles
        WHERE oid = operator_id AND (rolsuper OR rolbypassrls
          OR (relation.relowner = operator_id AND NOT relation.relforcerowsecurity))) THEN
      RAISE EXCEPTION 'Operator cannot establish unfiltered Auth visibility';
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'auth' AND c.relname IN ('users','sessions','mfa_factors','mfa_challenges')) <> 4 THEN
    RAISE EXCEPTION 'Required Auth relations are absent';
  END IF;
  FOR field IN SELECT * FROM (VALUES
    ('users','id','uuid'), ('users','email','textlike'),
    ('users','email_confirmed_at','timestamptz'), ('users','banned_until','timestamptz'),
    ('sessions','id','uuid'), ('sessions','user_id','uuid'), ('sessions','aal','textlike'),
    ('sessions','factor_id','uuid'), ('sessions','not_after','timestamptz'),
    ('sessions','created_at','timestamptz'),
    ('mfa_factors','id','uuid'), ('mfa_factors','user_id','uuid'),
    ('mfa_factors','factor_type','textlike'), ('mfa_factors','status','textlike'),
    ('mfa_challenges','id','uuid'), ('mfa_challenges','factor_id','uuid'),
    ('mfa_challenges','verified_at','timestamptz')
  ) AS required(table_name,column_name,type_name) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute AS a
        JOIN pg_catalog.pg_type AS t ON t.oid = a.atttypid
        JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace
      WHERE a.attrelid = pg_catalog.to_regclass('auth.' || field.table_name)
        AND a.attname = field.column_name AND a.attnum > 0 AND NOT a.attisdropped
        AND ((field.type_name = 'uuid' AND t.oid = 'pg_catalog.uuid'::regtype)
          OR (field.type_name = 'timestamptz' AND t.oid = 'pg_catalog.timestamptz'::regtype)
          OR (field.type_name = 'textlike' AND (t.oid IN ('pg_catalog.text'::regtype,'pg_catalog.varchar'::regtype)
            OR (t.typtype = 'e' AND n.nspname = 'auth'))))
    ) OR NOT pg_catalog.has_column_privilege(session_user,
      'auth.' || field.table_name, field.column_name, 'SELECT') THEN
      RAISE EXCEPTION 'Required Auth column shape or effective operator read is absent';
    END IF;
  END LOOP;
  -- The fresh foundation must not leave direct migrator Auth access behind.
  -- This is a refusal, NOT an implicit revoke/upgrade of an already applied foundation.
  IF pg_catalog.has_schema_privilege('stratum_migrator', 'auth', 'USAGE') THEN
    RAISE EXCEPTION 'Unexpected direct migrator Auth schema access';
  END IF;
  FOR relation IN SELECT c.oid FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'auth' AND c.relkind IN ('r','p','v','m') LOOP
    IF pg_catalog.has_table_privilege('stratum_migrator', relation.oid,
        'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR pg_catalog.has_any_column_privilege('stratum_migrator', relation.oid,
        'SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'Unexpected direct migrator Auth relation access';
    END IF;
  END LOOP;
  FOREACH caller IN ARRAY ARRAY['anon','authenticated','service_role','stratum_admin',
    'stratum_ingest','stratum_payment','stratum_outbox','stratum_demo','stratum_bootstrap'] LOOP
    IF pg_catalog.has_schema_privilege(caller, 'app_auth_bridge', 'USAGE,CREATE')
      OR pg_catalog.has_function_privilege(caller,
        'app_auth_bridge.require_install_context(boolean)', 'EXECUTE') THEN
      RAISE EXCEPTION 'Operator install boundary is reachable by a non-operator';
    END IF;
  END LOOP;
  IF pg_catalog.has_function_privilege('stratum_migrator',
      'app_auth_bridge.require_install_context(boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Migrator cannot call the operator install validator';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION app_auth_bridge.require_install_context(boolean)
  FROM PUBLIC, anon, authenticated, service_role, stratum_migrator, stratum_admin,
    stratum_ingest, stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;
SELECT app_auth_bridge.require_install_context(false);

-- Owner-rights, security-barrier views with exactly the required projections.
-- They may be structurally updatable: SELECT-only ACLs, not security_barrier,
-- are what deny writes. Cast Auth enum/text-like values to built-in text.
CREATE VIEW app_auth_bridge.users WITH (security_barrier = true, security_invoker = false) AS
  SELECT u.id, u.email::text AS email, u.email_confirmed_at, u.banned_until FROM auth.users AS u;
CREATE VIEW app_auth_bridge.sessions WITH (security_barrier = true, security_invoker = false) AS
  SELECT s.id, s.user_id, s.aal::text AS aal, s.factor_id, s.not_after, s.created_at FROM auth.sessions AS s;
CREATE VIEW app_auth_bridge.mfa_factors WITH (security_barrier = true, security_invoker = false) AS
  SELECT f.id, f.user_id, f.factor_type::text AS factor_type, f.status::text AS status FROM auth.mfa_factors AS f;
CREATE VIEW app_auth_bridge.mfa_challenges WITH (security_barrier = true, security_invoker = false) AS
  SELECT c.id, c.factor_id, c.verified_at FROM auth.mfa_challenges AS c;
REVOKE ALL ON ALL TABLES IN SCHEMA app_auth_bridge
  FROM PUBLIC, anon, authenticated, service_role, stratum_migrator, stratum_admin,
    stratum_ingest, stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;
GRANT USAGE ON SCHEMA app_auth_bridge TO stratum_migrator;
GRANT SELECT ON app_auth_bridge.users, app_auth_bridge.sessions,
  app_auth_bridge.mfa_factors, app_auth_bridge.mfa_challenges TO stratum_migrator;
DO $bridge$
DECLARE relation record; caller text;
BEGIN
  IF pg_catalog.has_schema_privilege('stratum_migrator','app_auth_bridge','CREATE') THEN
    RAISE EXCEPTION 'Migrator must not create operator bridge objects';
  END IF;
  FOR relation IN SELECT c.* FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app_auth_bridge' LOOP
    IF relation.relkind <> 'v' OR relation.relowner <> session_user::regrole::oid
      OR relation.reloptions IS DISTINCT FROM ARRAY['security_barrier=true','security_invoker=false']::text[]
      OR NOT pg_catalog.has_table_privilege('stratum_migrator', relation.oid, 'SELECT')
      OR pg_catalog.has_table_privilege('stratum_migrator', relation.oid,
        'SELECT WITH GRANT OPTION,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR pg_catalog.has_any_column_privilege('stratum_migrator', relation.oid,
        'INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'Auth bridge is not the exact operator-owned read-only surface';
    END IF;
    FOREACH caller IN ARRAY ARRAY['anon','authenticated','service_role','stratum_admin',
      'stratum_ingest','stratum_payment','stratum_outbox','stratum_demo','stratum_bootstrap'] LOOP
      IF pg_catalog.has_table_privilege(caller, relation.oid,
          'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR pg_catalog.has_any_column_privilege(caller, relation.oid,
          'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'Auth bridge relation is reachable by a non-migrator caller';
      END IF;
    END LOOP;
  END LOOP;
END;
$bridge$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
