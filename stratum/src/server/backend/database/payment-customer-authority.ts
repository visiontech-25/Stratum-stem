// Catalog-only checks for the sole customer payment function; never direct domain table reads.
export const paymentCustomerAuthorityCheck = `
SELECT current_user='stratum_payment_customer' AND session_user<>current_user
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit
   AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=current_user AND NOT rolcanlogin AND NOT rolinherit
   AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls)
 AND pg_catalog.pg_has_role(session_user,current_user,'MEMBER')
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname NOT IN(session_user,'stratum_payment_customer') AND pg_catalog.pg_has_role(session_user,oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname<>current_user AND pg_catalog.pg_has_role(current_user,oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class WHERE relowner IN(session_user::regrole,current_user::regrole))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc WHERE proowner IN(session_user::regrole,current_user::regrole))
 AND pg_catalog.has_schema_privilege(current_user,'app_private','USAGE')
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles caller CROSS JOIN pg_catalog.pg_namespace n
   WHERE caller.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
    AND (pg_catalog.has_schema_privilege(caller.oid,n.oid,'CREATE') OR n.nspname<>'app_private' AND pg_catalog.has_schema_privilege(caller.oid,n.oid,'USAGE')))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles caller CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE caller.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
    AND (c.relkind='S' AND pg_catalog.has_sequence_privilege(caller.oid,c.oid,'USAGE,SELECT,UPDATE') OR c.relkind IN('r','p','v','m','f')
     AND (pg_catalog.has_table_privilege(caller.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR EXISTS(
       SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege(caller.oid,c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')))))
 AND (SELECT count(*)=1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='app_private' AND pg_catalog.has_function_privilege(current_user,p.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles caller CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE caller.rolname IN(session_user,current_user) AND n.nspname IN('app_private','app_auth_bridge','auth','stratum_test_lab')
    AND (pg_catalog.has_function_privilege(caller.oid,p.oid,'EXECUTE WITH GRANT OPTION') OR pg_catalog.has_function_privilege(caller.oid,p.oid,'EXECUTE')
     AND (n.nspname<>'app_private' OR NOT p.prosecdef OR p.proowner<>'stratum_migrator'::regrole
       OR p.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR p.oid<>'app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)'::regprocedure))) AS allowed`;
