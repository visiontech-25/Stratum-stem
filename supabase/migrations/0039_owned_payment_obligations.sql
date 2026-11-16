-- Owned manual subscription obligations after0038/grants0059 and role0060. NOT RUN, 2026-11-11.
-- Two necessary stores only: immutable agreements/current submission and permanent code reservations.
-- Reuses customer_requests, live customer/legal authority and audit_events. No confirmation/entitlement yet.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE CHECK(reference ~ '^pay_[a-f0-9]{48}$'),
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  create_request uuid NOT NULL, submit_request uuid,
  plan_id uuid NOT NULL, plan_version integer NOT NULL,
  price_snapshot jsonb NOT NULL CHECK(jsonb_typeof(price_snapshot)='object' AND octet_length(price_snapshot::text)<=16000),
  policy_snapshot jsonb NOT NULL CHECK(jsonb_typeof(policy_snapshot)='object' AND octet_length(policy_snapshot::text)<=16000),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','submitted')),
  version integer NOT NULL DEFAULT 1 CHECK(version IN(1,2)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), due_at timestamptz NOT NULL,
  CHECK(isfinite(created_at) AND isfinite(due_at) AND due_at>created_at AND due_at<=created_at+interval '30 days'),
  CHECK((status='pending' AND version=1 AND submit_request IS NULL) OR (status='submitted' AND version=2 AND submit_request IS NOT NULL)),
  UNIQUE(customer_id,create_request), UNIQUE(customer_id,submit_request),
  FOREIGN KEY(customer_id,create_request) REFERENCES app_private.customer_requests(user_id,request_id) ON DELETE RESTRICT,
  FOREIGN KEY(customer_id,submit_request) REFERENCES app_private.customer_requests(user_id,request_id) ON DELETE RESTRICT,
  FOREIGN KEY(plan_id,plan_version) REFERENCES app_private.plan_versions(id,version) ON DELETE RESTRICT
);
CREATE INDEX payments_owned_keyset ON app_private.payments(customer_id,id);
CREATE TABLE app_private.payment_code_reservations (
  code text PRIMARY KEY CHECK(code ~ '^[A-Z0-9]{10}$'),
  payment_id uuid NOT NULL UNIQUE REFERENCES app_private.payments(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL, request_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(recorded_at)),
  FOREIGN KEY(customer_id,request_id) REFERENCES app_private.customer_requests(user_id,request_id) ON DELETE RESTRICT
);
ALTER TABLE app_private.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.payment_code_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.payments,app_private.payment_code_reservations FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer;

CREATE FUNCTION app_private.validate_payment_policy(p_policy jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE field text;
BEGIN
  IF p_policy IS NULL OR jsonb_typeof(p_policy) IS DISTINCT FROM 'object' OR octet_length(p_policy::text)>16000
    OR (SELECT count(*) FROM jsonb_object_keys(p_policy))<>12
    OR NOT(p_policy ?& ARRAY['version','timezone','dueMinutes','tillNumber','instructions','periodPolicy','refundPolicy','lateTransferPolicy','noticePreferencePolicy','reviewReference','periodRule','receiptDelivery'])
    OR p_policy->>'periodRule' IS DISTINCT FROM 'reviewed_explicit_calendar_month'
    OR jsonb_typeof(p_policy->'receiptDelivery') IS DISTINCT FROM 'string' OR p_policy->>'receiptDelivery' NOT IN('account_only','verified_email')
    OR jsonb_typeof(p_policy->'dueMinutes') IS DISTINCT FROM 'number' OR p_policy->>'dueMinutes' !~ '^[1-9][0-9]{0,4}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed payment policy required';
  END IF;
  IF (p_policy->>'dueMinutes')::integer NOT BETWEEN 5 AND 43200 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid due policy'; END IF;
  FOREACH field IN ARRAY ARRAY['version','timezone','tillNumber','instructions','periodPolicy','refundPolicy','lateTransferPolicy','noticePreferencePolicy','reviewReference'] LOOP
    IF jsonb_typeof(p_policy->field) IS DISTINCT FROM 'string' OR p_policy->>field IS DISTINCT FROM btrim(p_policy->>field)
      OR length(p_policy->>field) NOT BETWEEN 1 AND (CASE field WHEN 'version' THEN 80 WHEN 'timezone' THEN 80 WHEN 'tillNumber' THEN 10 WHEN 'reviewReference' THEN 200 WHEN 'noticePreferencePolicy' THEN 1000 ELSE 2000 END)
      OR p_policy->>field ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid payment policy text'; END IF;
  END LOOP;
  IF p_policy->>'tillNumber' !~ '^[0-9]{5,10}$' OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=p_policy->>'timezone') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit Till and timezone required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('reference',p.reference,'version',p.version,'status',p.status,'method','mpesa_till','purpose','subscription',
    'amountMinor',(p.price_snapshot->>'amountMinor')::bigint,'currency','KES','planId',p.plan_id,'planVersion',p.plan_version,
    'planName',p.price_snapshot->>'name','termsVersion',p.price_snapshot->>'termsVersion','termsSummary',p.price_snapshot->>'termsSummary',
    'policyVersion',p.policy_snapshot->>'version','timezone',p.policy_snapshot->>'timezone','tillNumber',p.policy_snapshot->>'tillNumber',
    'instructions',p.policy_snapshot->>'instructions','periodPolicy',p.policy_snapshot->>'periodPolicy',
    'refundPolicy',p.policy_snapshot->>'refundPolicy','lateTransferPolicy',p.policy_snapshot->>'lateTransferPolicy',
    'noticePreferencePolicy',p.policy_snapshot->>'noticePreferencePolicy','receiptDelivery',p.policy_snapshot->>'receiptDelivery','providerState',NULL,'createdAt',p.created_at,'dueAt',p.due_at,'subscription',NULL)
  FROM app_private.payments p WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.payment_blocks_creation(p_id uuid,p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT status='submitted' OR due_at>p_now FROM app_private.payments WHERE id=p_id;
$function$;
CREATE FUNCTION app_private.payment_allows_manual_submission(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT EXISTS(SELECT 1 FROM app_private.payments WHERE id=p_id AND status='pending');
$function$;
CREATE FUNCTION app_private.guard_payment_agreement() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE request app_private.customer_requests;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Payment evidence is retained'; END IF;
  IF current_setting('role')<>'stratum_payment_customer' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned payment runtime required'; END IF;
  SELECT * INTO request FROM app_private.customer_requests WHERE user_id=NEW.customer_id
    AND request_id=CASE WHEN TG_OP='INSERT' THEN NEW.create_request ELSE NEW.submit_request END;
  IF request.result IS NOT NULL OR request.operation IS DISTINCT FROM (CASE WHEN TG_OP='INSERT' THEN 'payment_create' ELSE 'payment_submit' END) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact incomplete request required'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.status<>'pending' OR NEW.submit_request IS NOT NULL
      OR NEW.created_at>clock_timestamp() OR NEW.created_at<=clock_timestamp()-interval '10 seconds' THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='New pending agreement required'; END IF;
    PERFORM app_private.validate_plan_payload(NEW.price_snapshot);
    PERFORM app_private.validate_payment_policy(NEW.policy_snapshot);
    IF NOT EXISTS(SELECT 1 FROM app_private.plan_publications WHERE id=NEW.plan_id AND version=NEW.plan_version AND payload=NEW.price_snapshot) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current published price required'; END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['status','version','submit_request']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','submit_request'])
      OR OLD.status<>'pending' OR NEW.status<>'submitted' OR NEW.version<>OLD.version+1 OR NEW.due_at<=clock_timestamp()
      OR NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations r WHERE r.payment_id=NEW.id
        AND r.customer_id=NEW.customer_id AND r.request_id=NEW.submit_request) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact unexpired reserved submission required'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payments_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.payments FOR EACH ROW EXECUTE FUNCTION app_private.guard_payment_agreement();
CREATE TRIGGER payments_no_truncate BEFORE TRUNCATE ON app_private.payments FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE TRIGGER payment_codes_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.payment_code_reservations FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.guard_payment_reservation() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role')<>'stratum_payment_customer' OR NOT EXISTS(
    SELECT 1 FROM app_private.payments p JOIN app_private.customer_requests r ON r.user_id=p.customer_id
    WHERE p.id=NEW.payment_id AND p.customer_id=NEW.customer_id AND p.status='pending' AND p.due_at>clock_timestamp()
      AND r.request_id=NEW.request_id AND r.operation='payment_submit' AND r.result IS NULL)
    OR NEW.recorded_at>clock_timestamp() OR NEW.recorded_at<=clock_timestamp()-interval '10 seconds' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact owned pending reservation required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payment_code_insert BEFORE INSERT ON app_private.payment_code_reservations FOR EACH ROW EXECUTE FUNCTION app_private.guard_payment_reservation();
CREATE FUNCTION app_private.payment_commit_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target_id uuid; payment app_private.payments;
BEGIN
  -- Each deferred event checks only its retained payment, using indexed evidence lookups.
  IF TG_TABLE_NAME='payments' THEN target_id:=NEW.id; ELSE target_id:=NEW.payment_id; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=target_id;
  IF payment.id IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.customer_requests r
      WHERE r.user_id=payment.customer_id AND r.request_id=payment.create_request AND r.operation='payment_create' AND r.result IS NOT NULL)
    OR payment.status='submitted' AND NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations c JOIN app_private.customer_requests r
      ON r.user_id=c.customer_id AND r.request_id=c.request_id WHERE c.payment_id=payment.id AND c.customer_id=payment.customer_id
        AND c.request_id=payment.submit_request AND r.operation='payment_submit' AND r.result IS NOT NULL)
    OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations c WHERE c.payment_id=payment.id
      AND (payment.status<>'submitted' OR payment.submit_request IS DISTINCT FROM c.request_id OR payment.customer_id<>c.customer_id)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Complete agreement and reservation evidence required'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER payment_complete AFTER INSERT OR UPDATE ON app_private.payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.payment_commit_guard();
CREATE CONSTRAINT TRIGGER payment_reservation_complete AFTER INSERT ON app_private.payment_code_reservations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.payment_commit_guard();

-- A sole new runtime entrypoint. Construct a transaction-local existing context value without widening
-- begin/consume_customer_operation or its callable inventory. Existing request helpers bind native digest.
CREATE FUNCTION app_private.payment_customer_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_policy jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; kind text; own app_private.customers; policy app_private.customer_policies;
  plan app_private.plan_publications; payment app_private.payments; cursor_id uuid; rows jsonb; next_id uuid; first_claim boolean;
  expected text[]; next_reference text; now_at timestamptz;
BEGIN
  IF current_setting('role')<>'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned payment runtime unavailable'; END IF;
  -- Match all staff/plan/fence ordering before the customer and payment locks; no provider network here.
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  PERFORM app_private.validate_payment_policy(p_policy);
  now_at:=clock_timestamp();
  IF EXISTS(SELECT 1 FROM app_private.payments WHERE policy_snapshot->>'version'=p_policy->>'version' AND policy_snapshot IS DISTINCT FROM p_policy) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='A policy version cannot identify changed instructions'; END IF;
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded payment command required'; END IF;
  kind:=p_command->>'kind';
  expected:=CASE kind WHEN 'payment_read' THEN ARRAY['kind','reference','after'] WHEN 'payment_create' THEN ARRAY['kind','requestId','planId','planVersion','policyVersion']
    WHEN 'payment_submit' THEN ARRAY['kind','requestId','reference','version','code'] END;
  IF expected IS NULL OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>cardinality(expected) OR NOT(p_command ?& expected) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed payment command required'; END IF;
  c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry; c.operation:=kind;
  own:=app_private.customer_require_owned(c,kind<>'payment_read');
  IF own.is_test OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Separate real customer identity required'; END IF;
  IF kind='payment_read' THEN
    IF p_command->'reference'<>'null'::jsonb THEN
      IF jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' OR p_command->'after'<>'null'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reference read required'; END IF;
      SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference';
      PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
      RETURN jsonb_build_object('state','payment','record',app_private.payment_owned_projection(payment.id),'policyVersion',p_policy->>'version');
    END IF;
    IF p_command->'after'<>'null'::jsonb THEN
      IF jsonb_typeof(p_command->'after') IS DISTINCT FROM 'string' OR p_command->>'after' !~ '^pay_[a-f0-9]{48}$' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Retained owned cursor required'; END IF;
      SELECT id INTO cursor_id FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'after';
      IF cursor_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Retained owned cursor required'; END IF;
    END IF;
    WITH candidates AS MATERIALIZED(SELECT id,row_number() OVER(ORDER BY id) AS n FROM app_private.payments
      WHERE customer_id=p_user AND (cursor_id IS NULL OR id>cursor_id) ORDER BY id LIMIT 31)
    SELECT coalesce(jsonb_agg(app_private.payment_owned_projection(id) ORDER BY id) FILTER(WHERE n<=30),'[]'::jsonb),
      (SELECT id FROM candidates WHERE n=30 AND EXISTS(SELECT 1 FROM candidates WHERE n=31)) INTO rows,next_id FROM candidates;
    SELECT reference INTO next_reference FROM app_private.payments WHERE id=next_id AND customer_id=p_user;
    PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
    RETURN jsonb_build_object('state','payments','records',rows,'next',next_reference,'policyVersion',p_policy->>'version');
  END IF;
  c.request_id:=(p_command->>'requestId')::uuid;
  IF jsonb_typeof(p_command->'requestId') IS DISTINCT FROM 'string' OR p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical request identity required'; END IF;
  c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Bounded customer requests exhausted'; END IF;
  first_claim:=app_private.customer_claim_request(c);
  IF NOT first_claim THEN
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user
      AND CASE kind WHEN 'payment_create' THEN create_request=c.request_id ELSE submit_request=c.request_id END;
    IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained payment receipt unavailable'; END IF;
    PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
    -- Creation replay returns the original agreement receipt, not a later submission snapshot.
    RETURN jsonb_build_object('state','committed','operation',kind,'requestId',c.request_id,'record',
      CASE WHEN kind='payment_create' THEN app_private.payment_owned_projection(payment.id)||jsonb_build_object('version',1,'status','pending','subscription',NULL,'method','mpesa_till','providerState',NULL)
        ELSE app_private.payment_owned_projection(payment.id)||jsonb_build_object('version',2,'status','submitted','subscription',NULL) END);
  END IF;
  IF kind='payment_create' THEN
    IF jsonb_typeof(p_command->'planId') IS DISTINCT FROM 'string' OR p_command->>'planId' IS DISTINCT FROM (p_command->>'planId')::uuid::text
      OR jsonb_typeof(p_command->'planVersion') IS DISTINCT FROM 'number' OR p_command->>'planVersion' !~ '^[1-9][0-9]{0,9}$'
      OR p_command->>'policyVersion' IS DISTINCT FROM p_policy->>'version' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed plan/policy required'; END IF;
    SELECT * INTO plan FROM app_private.plan_publications WHERE id=(p_command->>'planId')::uuid AND version=(p_command->>'planVersion')::integer FOR SHARE;
    policy:=app_private.customer_current_policy();
    IF plan.id IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.legal_documents WHERE id=policy.terms_id AND version=plan.payload->>'termsVersion') THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current published plan terms required'; END IF;
    IF (SELECT count(*) FROM app_private.payments WHERE customer_id=p_user)>=100
      OR EXISTS(SELECT 1 FROM app_private.payments WHERE customer_id=p_user AND plan_id=plan.id AND app_private.payment_blocks_creation(id,now_at)) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Existing obligation or review required'; END IF;
    INSERT INTO app_private.payments(reference,customer_id,create_request,plan_id,plan_version,price_snapshot,policy_snapshot,created_at,due_at)
      VALUES('pay_'||replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),16),p_user,c.request_id,plan.id,plan.version,plan.payload,p_policy,
        now_at,now_at+((p_policy->>'dueMinutes')::integer*interval '1 minute')) RETURNING * INTO payment;
  ELSE
    IF jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$'
      OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,9}$'
      OR jsonb_typeof(p_command->'code') IS DISTINCT FROM 'string' OR p_command->>'code' !~ '^[A-Z0-9]{10}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical owned code submission required'; END IF;
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
    IF payment.id IS NULL OR payment.status<>'pending' OR NOT app_private.payment_allows_manual_submission(payment.id)
      OR payment.version<>(p_command->>'version')::integer OR payment.due_at<=clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact pending unexpired obligation required'; END IF;
    INSERT INTO app_private.payment_code_reservations(code,payment_id,customer_id,request_id) VALUES(p_command->>'code',payment.id,p_user,c.request_id);
    UPDATE app_private.payments SET status='submitted',version=version+1,submit_request=c.request_id WHERE id=payment.id RETURNING * INTO payment;
  END IF;
  PERFORM app_private.customer_finish_request(c);
  RETURN jsonb_build_object('state','committed','operation',kind,'requestId',c.request_id,'record',app_private.payment_owned_projection(payment.id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.payment_allows_manual_submission(uuid),app_private.payment_blocks_creation(uuid,timestamptz),app_private.validate_payment_policy(jsonb),app_private.payment_owned_projection(uuid),app_private.guard_payment_agreement(),
  app_private.guard_payment_reservation(),app_private.payment_commit_guard(),app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
