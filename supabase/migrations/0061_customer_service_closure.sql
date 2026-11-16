-- After0060. Immediate owned service closure and a received deletion-review request. SOURCE ONLY, NOT RUN.
-- Reuses customer_rights(text), existing request/audit authority and per-customer advisory serialization.
-- No Auth deletion/replacement, staff membership/session change, automatic erasure, cancellation or refund.
-- A closure blocks service writes, new payment records and new native checkout claims after its COMMIT.
-- Existing transfer evidence/rights/owned reads/consent withdrawal remain; external checkout cannot be recalled.
-- READ COMMITTED is required so a lock waiter cannot authorize services from a pre-closure snapshot.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

CREATE TABLE app_private.customer_service_closures (
  user_id uuid PRIMARY KEY REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  rights_request_id uuid NOT NULL UNIQUE REFERENCES app_private.customer_rights_requests(id) ON DELETE RESTRICT,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  profile_version bigint NOT NULL CHECK(profile_version>0),
  closed_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(closed_at)),
  FOREIGN KEY(user_id,request_id) REFERENCES app_private.customer_requests(user_id,request_id) ON DELETE RESTRICT
);
ALTER TABLE app_private.customer_service_closures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_service_closures FROM PUBLIC,anon,authenticated,service_role,
  stratum_admin,stratum_customer,stratum_support,stratum_rights,stratum_payment_customer,stratum_paystack_checkout,stratum_audit;
CREATE TRIGGER customer_service_closure_immutable BEFORE UPDATE OR DELETE ON app_private.customer_service_closures
  FOR EACH ROW EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE TRIGGER customer_service_closure_no_truncate BEFORE TRUNCATE ON app_private.customer_service_closures
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();

CREATE FUNCTION app_private.guard_customer_service_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE rights app_private.customer_rights_requests; payload jsonb;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_customer' OR session_user=current_user
    OR current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned serialized closure required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||NEW.user_id::text,0));
  SELECT * INTO rights FROM app_private.customer_rights_requests WHERE id=NEW.rights_request_id;
  payload:=jsonb_build_object('kind','rights','requestId',NEW.request_id::text,'requestType','delete',
    'message',rights.message,'closeServices',true,'expectedVersion',NEW.profile_version);
  IF rights.id IS NULL OR rights.customer_id IS DISTINCT FROM NEW.user_id OR rights.request_type<>'delete' OR rights.status<>'received'
    OR NEW.command_digest IS DISTINCT FROM encode(sha256(convert_to(payload::text,'UTF8')),'hex')
    OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=NEW.user_id AND version=NEW.profile_version)
    OR NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=NEW.user_id AND request_id=NEW.request_id
      AND operation='rights' AND digest=NEW.command_digest AND result IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact closure request and owned version required'; END IF;
  NEW.closed_at:=clock_timestamp();
  RETURN NEW;
END;
$function$;
CREATE TRIGGER customer_service_closure_insert BEFORE INSERT ON app_private.customer_service_closures
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_customer_service_closure();

CREATE FUNCTION app_private.customer_service_closure_complete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=NEW.user_id AND request_id=NEW.request_id
      AND operation='rights' AND digest=NEW.command_digest AND result='{"state":"committed","operation":"rights"}'::jsonb)
    OR NOT EXISTS(SELECT 1 FROM app_private.customer_rights_requests WHERE id=NEW.rights_request_id
      AND customer_id=NEW.user_id AND request_type='delete' AND status='received')
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=NEW.user_id AND target_id=NEW.user_id
      AND operation='customer.rights' AND outcome='committed' AND correlation_id=NEW.request_id AND recorded_at>=NEW.closed_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Closure, review request, receipt and audit must commit together'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER customer_service_closure_completion AFTER INSERT ON app_private.customer_service_closures
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.customer_service_closure_complete();

-- Preserve the exact payload/digest consumer; a closed customer cannot replay service changes or grant new consent.
CREATE OR REPLACE FUNCTION app_private.customer_validate_payload(c app_private.customer_operation_contexts,p_payload text,p_fields text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE data jsonb; actual text[]; expected text[];
BEGIN
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current customer access snapshot required'; END IF;
  IF p_payload IS NULL OR octet_length(p_payload)>16384 THEN RAISE EXCEPTION 'Invalid customer command'; END IF;
  data:=p_payload::jsonb;
  IF jsonb_typeof(data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid customer command'; END IF;
  SELECT array_agg(k ORDER BY k) INTO actual FROM jsonb_object_keys(data) k;
  SELECT array_agg(k ORDER BY k) INTO expected FROM unnest(p_fields) k;
  IF actual IS DISTINCT FROM expected OR data->>'kind' IS DISTINCT FROM c.operation
    OR (c.operation<>'read' AND (data->>'requestId')::uuid IS DISTINCT FROM c.request_id)
    OR (c.operation<>'read' AND c.digest IS DISTINCT FROM encode(sha256(convert_to(data::text,'UTF8')),'hex')) THEN
    RAISE EXCEPTION 'Customer command binding mismatch'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.customer_service_closures WHERE user_id=c.user_id)
    AND NOT(c.operation IN('read','rights','revoke_all') OR c.operation='consent' AND data->'granted'='false'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Customer services are closed'; END IF;
  RETURN data;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.customer_rights(p_payload text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; data jsonb; owned app_private.customers; rights_id uuid; closing boolean;
BEGIN
  c:=app_private.consume_customer_operation('rights');
  IF p_payload IS NULL OR octet_length(p_payload)>16384 THEN RAISE EXCEPTION 'Invalid rights request'; END IF;
  data:=p_payload::jsonb; closing:=data ? 'closeServices';
  data:=app_private.customer_validate_payload(c,p_payload,CASE WHEN closing
    THEN ARRAY['kind','requestId','requestType','message','closeServices','expectedVersion']
    ELSE ARRAY['kind','requestId','requestType','message'] END);
  IF NOT app_private.customer_claim_request(c) THEN
    RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  owned:=app_private.customer_require_owned(c,false);
  IF data->>'requestType' NOT IN('access','correction','export','delete') OR jsonb_typeof(data->'message') IS DISTINCT FROM 'string'
    OR length(data->>'message') NOT BETWEEN 10 AND 4000 OR data->>'message' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid rights request'; END IF;
  IF closing AND (data->'closeServices' IS DISTINCT FROM 'true'::jsonb OR data->>'requestType'<>'delete'
    OR data->>'requestId' IS DISTINCT FROM c.request_id::text OR jsonb_typeof(data->'expectedVersion') IS DISTINCT FROM 'number'
    OR data->>'expectedVersion' !~ '^[1-9][0-9]{0,15}$' OR (data->>'expectedVersion')::bigint<>owned.version
    OR (data->>'expectedVersion')::bigint>9007199254740991
    OR EXISTS(SELECT 1 FROM app_private.customer_service_closures WHERE user_id=c.user_id)) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Fresh active owned profile required for closure'; END IF;
  INSERT INTO app_private.customer_rights_requests(customer_id,request_type,message)
    VALUES(c.user_id,data->>'requestType',data->>'message') RETURNING id INTO rights_id;
  IF closing THEN
    INSERT INTO app_private.customer_service_closures(user_id,request_id,rights_request_id,command_digest,profile_version)
      VALUES(c.user_id,c.request_id,rights_id,c.digest,owned.version);
  END IF;
  RETURN app_private.customer_finish_request(c);
END;
$function$;

-- The old full owned-history/thread/release reader stays internal; only the existing entrypoint remains granted.
ALTER FUNCTION app_private.customer_read(text) RENAME TO customer_read_before_service_closure;
CREATE FUNCTION app_private.customer_read(p_payload text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE user_value uuid; result jsonb;
BEGIN
  SELECT user_id INTO user_value FROM app_private.customer_operation_contexts
    WHERE backend_pid=pg_backend_pid() AND transaction_id=pg_current_xact_id();
  result:=app_private.customer_read_before_service_closure(p_payload);
  IF result->>'state'='account' AND jsonb_typeof(result->'customer')='object' THEN
    IF user_value IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Consumed owned read required'; END IF;
    result:=jsonb_set(result,'{customer,serviceAccess}',to_jsonb(CASE WHEN EXISTS(
      SELECT 1 FROM app_private.customer_service_closures WHERE user_id=user_value) THEN 'closed'::text ELSE 'active'::text END),true);
  END IF;
  RETURN result;
END;
$function$;

-- Replays of already retained evidence remain possible. Only a new obligation/attempt insertion is fenced.
CREATE FUNCTION app_private.guard_closed_customer_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE user_value uuid;
BEGIN
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current customer service snapshot required'; END IF;
  IF TG_TABLE_NAME='payments' THEN user_value:=NEW.customer_id;
  ELSIF TG_TABLE_NAME='paystack_attempts' THEN
    SELECT customer_id INTO user_value FROM app_private.payments WHERE id=NEW.payment_id;
  ELSE RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed financial target required'; END IF;
  IF user_value IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned customer required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||user_value::text,0));
  IF EXISTS(SELECT 1 FROM app_private.customer_service_closures WHERE user_id=user_value) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Closed customer cannot create an agreement or checkout attempt'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payment_customer_service_access BEFORE INSERT ON app_private.payments
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_closed_customer_payment();
CREATE TRIGGER paystack_customer_service_access BEFORE INSERT ON app_private.paystack_attempts
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_closed_customer_payment();

-- Preserve retained totals and legacy audit pagination; add lifecycle counts from one native snapshot.
ALTER FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) RENAME TO audit_read_before_service_closure;
CREATE FUNCTION app_private.audit_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; result jsonb;
BEGIN
  IF p_command IS DISTINCT FROM '{"kind":"overview"}'::jsonb THEN
    RETURN app_private.audit_read_before_service_closure(p_handle,p_actor,p_session,p_command); END IF;
  IF current_setting('role') IS DISTINCT FROM 'stratum_audit' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_audit','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed audit capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current cofounder audit authority required'; END IF;
  WITH bounded AS MATERIALIZED (SELECT c.is_test, EXISTS(SELECT 1 FROM app_private.customer_service_closures s WHERE s.user_id=c.id) AS closed
    FROM app_private.customers c LIMIT 100001),
  counts AS (SELECT count(*) AS total,count(*) FILTER(WHERE NOT is_test) AS customers,count(*) FILTER(WHERE is_test) AS tests,
    count(*) FILTER(WHERE NOT is_test AND NOT closed) AS active_customers,count(*) FILTER(WHERE NOT is_test AND closed) AS closed_customers,
    count(*) FILTER(WHERE is_test AND NOT closed) AS active_tests,count(*) FILTER(WHERE is_test AND closed) AS closed_tests FROM bounded)
  SELECT CASE WHEN total>100000 THEN NULL ELSE jsonb_build_object('state','overview',
    'recordedAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'customerDefinition','retained_onboarded_records','customerCount',customers,'testCustomerCount',tests,'totalCustomerCount',total,
    'databaseBytes',pg_database_size(current_database())::text,'customerTableBytes',pg_total_relation_size('app_private.customers'::regclass)::text,
    'lifecycle',jsonb_build_object('definition','open_until_customer_service_closure','activeCustomers',active_customers,
      'closedCustomers',closed_customers,'activeTests',active_tests,'closedTests',closed_tests)) END INTO result FROM counts;
  IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Customer overview exceeds read bound'; END IF;
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION app_private.guard_customer_service_closure(),app_private.customer_service_closure_complete(),
  app_private.guard_closed_customer_payment(),app_private.customer_read_before_service_closure(text),
  app_private.audit_read_before_service_closure(text,uuid,uuid,jsonb),
  app_private.customer_validate_payload(app_private.customer_operation_contexts,text,text[]),app_private.customer_rights(text),
  app_private.customer_read(text),app_private.audit_read(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights,
    stratum_payment_customer,stratum_paystack_checkout,stratum_audit;
GRANT EXECUTE ON FUNCTION app_private.customer_read(text),app_private.customer_rights(text) TO stratum_customer;
GRANT EXECUTE ON FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) TO stratum_audit;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
