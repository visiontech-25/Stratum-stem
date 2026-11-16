-- Owned overdue manual evidence intake after0050. NOT RUN, 2026-11-12.
-- Reuses payment_submit/customer_requests/permanent reservations. No new role/table/grant/runtime signature.
-- Recording a code is not payment verification, late-policy permission, refund or closed-record reopening.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Fresh and replayed submissions preserve the original command/receipt, even after later reconciliation.
-- Due time limits transfer/activation policy, not an owner's ability to report an already-sent transfer.
CREATE FUNCTION app_private.payment_submit_evidence(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; payment app_private.payments; reservation app_private.payment_code_reservations;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned payment capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>5 OR NOT(p_command ?& ARRAY['kind','requestId','reference','version','code'])
    OR p_command->>'kind' IS DISTINCT FROM 'payment_submit'
    OR EXISTS(SELECT 1 FROM jsonb_each(p_command) item WHERE jsonb_typeof(item.value) IS DISTINCT FROM CASE WHEN item.key='version' THEN 'number' ELSE 'string' END)
    OR p_command->>'requestId' !~ '^[a-f0-9-]{36}$' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$'
    OR p_command->'version' IS DISTINCT FROM '1'::jsonb OR p_command->>'code' !~ '^[A-Z0-9]{10}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned pending-code command required'; END IF;
  c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry;
  c.operation:='payment_submit'; c.request_id:=(p_command->>'requestId')::uuid;
  c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical request required'; END IF;
  -- Evidence reporting grants no new agreement/service eligibility and need not accept replacement terms.
  PERFORM app_private.customer_require_owned(c,false);
  IF EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_user AND NOT is_test) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Separate real customer required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Request bound exhausted'; END IF;
  IF app_private.customer_claim_request(c) THEN
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
    IF payment.id IS NULL OR payment.status<>'pending' OR payment.version<>1 OR payment.closed_as IS NOT NULL
      OR NOT app_private.payment_allows_manual_submission(payment.id)
      OR NOT coalesce((app_private.payment_agreed_methods(payment.id)->>'manual')::boolean,false)
      OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id)
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=payment.id) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact still-open untouched manual agreement required'; END IF;
    INSERT INTO app_private.payment_code_reservations(code,payment_id,customer_id,request_id)
      VALUES(p_command->>'code',payment.id,p_user,c.request_id);
    UPDATE app_private.payments SET status='submitted',version=2,submit_request=c.request_id WHERE id=payment.id RETURNING * INTO payment;
    PERFORM app_private.customer_finish_request(c);
  ELSE
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' AND submit_request=c.request_id;
    SELECT * INTO reservation FROM app_private.payment_code_reservations WHERE payment_id=payment.id;
    IF payment.id IS NULL OR payment.status<>'submitted' OR payment.version<>2 OR payment.closed_as IS NOT NULL
      OR reservation.customer_id IS DISTINCT FROM p_user OR reservation.request_id IS DISTINCT FROM c.request_id
      OR reservation.code IS DISTINCT FROM p_command->>'code' THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained exact submission evidence required'; END IF;
  END IF;
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  RETURN jsonb_build_object('state','committed','operation','payment_submit','requestId',c.request_id,
    'record',app_private.payment_owned_projection(payment.id)||jsonb_build_object('version',2,'status','submitted','subscription',NULL));
END;
$function$;

-- Preserve creation/renewal/closure and immutable receipt-choice behavior at the same granted entrypoint.
CREATE OR REPLACE FUNCTION app_private.payment_customer_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_policy jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; payment app_private.payments; selection jsonb; retained jsonb; reply jsonb;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned payment capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  IF p_policy IS DISTINCT FROM '{}'::jsonb OR p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded native-policy command required'; END IF;
  IF p_command->>'kind'='payment_submit' THEN
    RETURN app_private.payment_submit_evidence(p_user,p_session,p_email,p_expiry,p_command);
  END IF;
  IF p_command->>'kind' IS DISTINCT FROM 'payment_receipt_preference' THEN
    reply:=app_private.payment_customer_before_receipt(p_user,p_session,p_email,p_expiry,p_command,p_policy);
    IF p_command->>'kind' IN('payment_create','payment_renew') THEN
      reply:=jsonb_set(reply,'{record,receiptPreference}',jsonb_build_object('version',0,'delivery',reply->'record'->>'receiptDelivery'),true);
    END IF;
    RETURN reply;
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>5 OR NOT(p_command ?& ARRAY['kind','requestId','reference','version','delivery'])
    OR jsonb_typeof(p_command->'requestId') IS DISTINCT FROM 'string' OR p_command->>'requestId' !~ '^[a-f0-9-]{36}$'
    OR jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^(0|[1-9][0-9]?)$'
    OR jsonb_typeof(p_command->'delivery') IS DISTINCT FROM 'string' OR p_command->>'delivery' NOT IN('account_only','verified_email') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned receipt command required'; END IF;
  c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry;
  c.operation:='payment_receipt_preference'; c.request_id:=(p_command->>'requestId')::uuid;
  c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical request required'; END IF;
  PERFORM app_private.customer_require_owned(c,p_command->>'delivery'='verified_email');
  IF EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_user AND NOT is_test) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Separate real customer required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Request bound exhausted'; END IF;
  IF app_private.customer_claim_request(c) THEN
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
    selection:=app_private.payment_receipt_selection(payment.id);
    IF payment.id IS NULL OR selection->'version' IS DISTINCT FROM p_command->'version' THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact retained receipt version required'; END IF;
    retained:=jsonb_build_object('reference',payment.reference,'version',(p_command->>'version')::integer+1,'delivery',p_command->>'delivery');
    UPDATE app_private.customer_requests SET payment_receipt_preference=retained WHERE user_id=p_user AND request_id=c.request_id;
    PERFORM app_private.customer_finish_request(c);
  ELSE
    SELECT payment_receipt_preference INTO retained FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id;
    IF retained IS NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained receipt choice required'; END IF;
  END IF;
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  RETURN jsonb_build_object('state','receipt_preference','operation','payment_receipt_preference','requestId',c.request_id,
    'reference',retained->>'reference','preference',retained- 'reference');
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.guard_payment_agreement() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE retained app_private.customer_requests; parent app_private.payments;
BEGIN
  IF TG_OP='DELETE' OR current_setting('role')<>'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Restricted owned payment mutation required'; END IF;
  SELECT * INTO retained FROM app_private.customer_requests WHERE user_id=NEW.customer_id AND request_id=
    CASE WHEN TG_OP='INSERT' THEN NEW.create_request WHEN NEW.closed_as IS NOT NULL THEN NEW.close_request ELSE NEW.submit_request END;
  IF retained.request_id IS NULL OR retained.result IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact incomplete request required'; END IF;
  IF TG_OP='INSERT' THEN
    IF retained.operation IS DISTINCT FROM (CASE WHEN NEW.renewal_of IS NULL THEN 'payment_create' ELSE 'payment_renew' END)
      OR NEW.version<>1 OR NEW.status<>'pending' OR NEW.submit_request IS NOT NULL OR NEW.closed_as IS NOT NULL
      OR NEW.created_at>clock_timestamp() OR NEW.created_at<=clock_timestamp()-interval '10 seconds'
      OR NEW.due_at IS DISTINCT FROM NEW.created_at+((NEW.policy_snapshot->>'dueMinutes')::integer*interval '1 minute') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh immutable pending agreement required'; END IF;
    PERFORM app_private.validate_plan_payload(NEW.price_snapshot);
    PERFORM app_private.validate_payment_policy(NEW.policy_snapshot);
    IF NOT EXISTS(SELECT 1 FROM app_private.plan_publications WHERE id=NEW.plan_id AND version=NEW.plan_version AND payload=NEW.price_snapshot) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current published price required'; END IF;
    IF NEW.renewal_of IS NOT NULL THEN
      SELECT * INTO parent FROM app_private.payments WHERE id=NEW.renewal_of;
      IF parent.customer_id IS DISTINCT FROM NEW.customer_id OR parent.plan_id IS DISTINCT FROM NEW.plan_id
        OR NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=parent.id AND decision='confirmed' AND period_ends_at<=NEW.created_at) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned completed reviewed period required'; END IF;
    END IF;
  ELSIF NEW.closed_as IS NOT NULL THEN
    IF (to_jsonb(NEW)-ARRAY['closed_as','close_request','closed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['closed_as','close_request','closed_at'])
      OR OLD.closed_as IS NOT NULL OR OLD.status<>'pending' OR OLD.version<>1
      OR retained.operation IS DISTINCT FROM (CASE NEW.closed_as WHEN 'expired' THEN 'payment_expire' ELSE 'payment_cancel' END)
      OR NEW.closed_at>clock_timestamp() OR NEW.closed_at<=clock_timestamp()-interval '10 seconds'
      OR NEW.closed_as='expired' AND NEW.due_at>NEW.closed_at
      OR EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=NEW.id)
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=NEW.id)
      OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=NEW.id) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Only untouched instructions can close'; END IF;
  ELSE
    IF retained.operation IS DISTINCT FROM 'payment_submit' OR OLD.closed_as IS NOT NULL
      OR (to_jsonb(NEW)-ARRAY['status','version','submit_request']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','version','submit_request'])
      OR OLD.status<>'pending' OR OLD.version<>1 OR NEW.status<>'submitted' OR NEW.version<>2
      OR NOT app_private.payment_allows_manual_submission(OLD.id)
      OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=NEW.id)
      OR NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations r WHERE r.payment_id=NEW.id
        AND r.customer_id=NEW.customer_id AND r.request_id=NEW.submit_request
        AND retained.digest=encode(sha256(convert_to(jsonb_build_object('kind','payment_submit','requestId',r.request_id,
          'reference',NEW.reference,'version',1,'code',r.code)::text,'UTF8')),'hex')) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact open permanent submission required'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.guard_payment_reservation() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') OR NOT EXISTS(
    SELECT 1 FROM app_private.payments p JOIN app_private.customer_requests r ON r.user_id=p.customer_id
    WHERE p.id=NEW.payment_id AND p.customer_id=NEW.customer_id AND p.status='pending' AND p.version=1 AND p.closed_as IS NULL
      AND app_private.payment_allows_manual_submission(p.id)
      AND coalesce((app_private.payment_agreed_methods(p.id)->>'manual')::boolean,false)
      AND NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=p.id)
      AND r.request_id=NEW.request_id AND r.operation='payment_submit' AND r.result IS NULL
      AND r.digest=encode(sha256(convert_to(jsonb_build_object('kind','payment_submit','requestId',NEW.request_id,
        'reference',p.reference,'version',1,'code',NEW.code)::text,'UTF8')),'hex'))
    OR NEW.recorded_at>clock_timestamp() OR NEW.recorded_at<=clock_timestamp()-interval '10 seconds' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact owned open reservation required'; END IF;
  RETURN NEW;
END;
$function$;

-- Existing deferred payment/reservation triggers retain their identities. A completed submission also
-- requires the exact canonical code/request digest and sanitized audit, not just a nonempty result.
CREATE OR REPLACE FUNCTION app_private.payment_commit_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target_id uuid; payment app_private.payments; retained app_private.customer_requests; command jsonb;
BEGIN
  IF TG_TABLE_NAME='payments' THEN target_id:=NEW.id; ELSE target_id:=NEW.payment_id; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=target_id;
  IF payment.id IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.customer_requests r WHERE r.user_id=payment.customer_id
      AND r.request_id=payment.create_request AND r.operation=CASE WHEN payment.renewal_of IS NULL THEN 'payment_create' ELSE 'payment_renew' END
      AND r.result=jsonb_build_object('state','committed','operation',r.operation))
    OR payment.status='submitted' AND NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations c JOIN app_private.customer_requests r
      ON r.user_id=c.customer_id AND r.request_id=c.request_id WHERE c.payment_id=payment.id AND c.customer_id=payment.customer_id
        AND c.request_id=payment.submit_request AND r.operation='payment_submit' AND r.result=jsonb_build_object('state','committed','operation','payment_submit')
        AND r.digest=encode(sha256(convert_to(jsonb_build_object('kind','payment_submit','requestId',c.request_id,
          'reference',payment.reference,'version',1,'code',c.code)::text,'UTF8')),'hex')
        AND NOT EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=payment.id)
        AND EXISTS(SELECT 1 FROM app_private.audit_events a WHERE a.actor_id=payment.customer_id AND a.target_id=payment.customer_id
          AND a.operation='customer.payment_submit' AND a.correlation_id=c.request_id AND a.outcome='committed'
          AND a.recorded_at>=c.recorded_at AND a.recorded_at<=clock_timestamp()))
    OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations c WHERE c.payment_id=payment.id
      AND (payment.status<>'submitted' OR payment.submit_request IS DISTINCT FROM c.request_id OR payment.customer_id<>c.customer_id)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Complete agreement and permanent reservation required'; END IF;
  IF payment.renewal_of IS NOT NULL THEN
    command:=jsonb_build_object('kind','payment_renew','requestId',payment.create_request,'reference',
      (SELECT reference FROM app_private.payments WHERE id=payment.renewal_of),'version',3,'planId',payment.plan_id,
      'planVersion',payment.plan_version,'policyVersion',payment.policy_snapshot->>'version');
    SELECT * INTO retained FROM app_private.customer_requests WHERE user_id=payment.customer_id AND request_id=payment.create_request;
    IF retained.digest IS DISTINCT FROM encode(sha256(convert_to(command::text,'UTF8')),'hex')
      OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=payment.customer_id AND target_id=payment.customer_id
        AND operation='customer.payment_renew' AND correlation_id=payment.create_request AND outcome='committed'
        AND recorded_at>=payment.created_at AND recorded_at<=clock_timestamp()) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact renewal request and audit required'; END IF;
  END IF;
  IF payment.closed_as IS NOT NULL THEN
    command:=jsonb_build_object('kind',CASE payment.closed_as WHEN 'expired' THEN 'payment_expire' ELSE 'payment_cancel' END,
      'requestId',payment.close_request,'reference',payment.reference,'version',1);
    SELECT * INTO retained FROM app_private.customer_requests WHERE user_id=payment.customer_id AND request_id=payment.close_request;
    IF retained.operation IS DISTINCT FROM command->>'kind'
      OR retained.digest IS DISTINCT FROM encode(sha256(convert_to(command::text,'UTF8')),'hex')
      OR retained.result IS DISTINCT FROM jsonb_build_object('state','committed','operation',command->>'kind')
      OR EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=payment.id)
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=payment.id)
      OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id)
      OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=payment.customer_id AND target_id=payment.customer_id
        AND operation='customer.'||(command->>'kind') AND correlation_id=payment.close_request AND outcome='committed'
        AND recorded_at>=payment.closed_at AND recorded_at<=clock_timestamp()) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact untouched closure request and audit required'; END IF;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.payment_submit_evidence(uuid,uuid,text,timestamptz,jsonb),
  app_private.guard_payment_agreement(),app_private.guard_payment_reservation(),app_private.payment_commit_guard()
  FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer,stratum_billing,stratum_paystack_checkout,stratum_paystack_webhook,stratum_billing_delivery,stratum_billing_evidence;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
