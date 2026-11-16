-- Owned untouched-obligation closure and explicit monthly renewal after0044/grants0068. NOT RUN.
-- Reuses payments/customer_requests/audit. No scheduler, new ledger, refund, provider call or automatic charge.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.payments
  ADD COLUMN closed_as text CHECK(closed_as IN('cancelled','expired')),
  ADD COLUMN close_request uuid,
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN renewal_of uuid UNIQUE REFERENCES app_private.payments(id) ON DELETE RESTRICT,
  ADD CONSTRAINT payment_close_request FOREIGN KEY(customer_id,close_request)
    REFERENCES app_private.customer_requests(user_id,request_id) ON DELETE RESTRICT,
  ADD CONSTRAINT payment_closed_pair CHECK((closed_as IS NULL AND close_request IS NULL AND closed_at IS NULL)
    OR (closed_as IS NOT NULL AND close_request IS NOT NULL AND closed_at IS NOT NULL AND isfinite(closed_at)
      AND closed_at>=created_at AND status='pending' AND version=1 AND submit_request IS NULL));
ALTER FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb) RENAME TO payment_customer_core;
REVOKE ALL ON FUNCTION app_private.payment_customer_core(uuid,uuid,text,timestamptz,jsonb,jsonb) FROM stratum_payment_customer;

-- Terminal customer closure describes withdrawal of untouched instructions, never absence of a transfer.
CREATE OR REPLACE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.payment_agreement_projection(p.id)||app_private.paystack_owned_projection(p.id)||jsonb_build_object(
    'status',coalesce(r.decision,p.closed_as,p.status),'version',CASE WHEN r.payment_id IS NOT NULL OR p.closed_as IS NOT NULL THEN 3 ELSE p.version END,
    'subscription',CASE WHEN r.decision='confirmed' THEN jsonb_build_object('startsAt',r.period_starts_at,'endsAt',r.period_ends_at) ELSE NULL END)
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_allows_manual_submission(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT EXISTS(SELECT 1 FROM app_private.payments WHERE id=p_id AND status='pending' AND closed_as IS NULL)
    AND NOT EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=p_id);
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_blocks_creation(p_id uuid,p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE WHEN r.payment_id IS NOT NULL THEN r.decision='confirmed' AND r.period_ends_at>p_now
    ELSE p.closed_as IS NULL END
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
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
      OR OLD.status<>'pending' OR NEW.status<>'submitted' OR NEW.version<>OLD.version+1 OR NEW.due_at<=clock_timestamp()
      OR NOT app_private.payment_allows_manual_submission(OLD.id)
      OR NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations r WHERE r.payment_id=NEW.id
        AND r.customer_id=NEW.customer_id AND r.request_id=NEW.submit_request) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact unexpired reserved submission required'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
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
        AND c.request_id=payment.submit_request AND r.operation='payment_submit' AND r.result=jsonb_build_object('state','committed','operation','payment_submit'))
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
CREATE FUNCTION app_private.payment_customer_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_policy jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; kind text; payment app_private.payments; parent app_private.payments;
  plan app_private.plan_publications; policy app_private.customer_policies; expected text[]; first_claim boolean; now_at timestamptz;
BEGIN
  IF current_setting('role')<>'stratum_payment_customer' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned payment capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded owned command required'; END IF;
  kind:=p_command->>'kind';
  IF kind IN('payment_read','payment_create','payment_submit') THEN
    RETURN app_private.payment_customer_core(p_user,p_session,p_email,p_expiry,p_command,p_policy); END IF;
  expected:=CASE kind WHEN 'payment_cancel' THEN ARRAY['kind','requestId','reference','version']
    WHEN 'payment_expire' THEN ARRAY['kind','requestId','reference','version']
    WHEN 'payment_renew' THEN ARRAY['kind','requestId','reference','version','planId','planVersion','policyVersion'] END;
  IF expected IS NULL OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>cardinality(expected) OR NOT(p_command ?& expected)
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string'
    OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' OR jsonb_typeof(p_command->'requestId') IS DISTINCT FROM 'string'
    OR p_command->>'requestId' !~ '^[a-f0-9-]{36}$' OR p_command->'version' IS DISTINCT FROM (CASE kind WHEN 'payment_renew' THEN '3'::jsonb ELSE '1'::jsonb END) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact closure or renewal selection required'; END IF;
  c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry; c.operation:=kind;
  c.request_id:=(p_command->>'requestId')::uuid; c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical request required'; END IF;
  PERFORM app_private.customer_require_owned(c,kind='payment_renew');
  IF EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_user AND NOT is_test) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Separate real customer required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Request bound exhausted'; END IF;
  first_claim:=app_private.customer_claim_request(c);
  IF NOT first_claim THEN
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND
      CASE WHEN kind='payment_renew' THEN create_request=c.request_id ELSE close_request=c.request_id END;
    IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained lifecycle receipt required'; END IF;
    PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
    RETURN jsonb_build_object('state','committed','operation',kind,'requestId',c.request_id,'record',
      CASE WHEN kind='payment_renew' THEN app_private.payment_agreement_projection(payment.id)||jsonb_build_object(
        'status','pending','version',1,'method','mpesa_till','providerState',NULL,'subscription',NULL)
        ELSE app_private.payment_owned_projection(payment.id) END);
  END IF;
  SELECT * INTO parent FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
  IF parent.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned agreement required'; END IF;
  now_at:=clock_timestamp();
  IF kind='payment_renew' THEN
    PERFORM app_private.validate_payment_policy(p_policy);
    IF jsonb_typeof(p_command->'planId') IS DISTINCT FROM 'string' OR p_command->>'planId' IS DISTINCT FROM parent.plan_id::text
      OR jsonb_typeof(p_command->'planVersion') IS DISTINCT FROM 'number' OR p_command->>'planVersion' !~ '^[1-9][0-9]{0,9}$'
      OR jsonb_typeof(p_command->'policyVersion') IS DISTINCT FROM 'string' OR p_command->>'policyVersion' IS DISTINCT FROM p_policy->>'version'
      OR NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=parent.id AND decision='confirmed' AND period_ends_at<=now_at)
      OR EXISTS(SELECT 1 FROM app_private.payments WHERE renewal_of=parent.id)
      OR (SELECT count(*) FROM app_private.payments WHERE customer_id=p_user)>=100
      OR EXISTS(SELECT 1 FROM app_private.payments WHERE customer_id=p_user AND plan_id=parent.plan_id AND id<>parent.id
        AND app_private.payment_blocks_creation(id,now_at))
      OR EXISTS(SELECT 1 FROM app_private.payments WHERE policy_snapshot->>'version'=p_policy->>'version' AND policy_snapshot IS DISTINCT FROM p_policy) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Completed period and one current renewed agreement required'; END IF;
    SELECT * INTO plan FROM app_private.plan_publications WHERE id=parent.plan_id AND version=(p_command->>'planVersion')::integer FOR SHARE;
    policy:=app_private.customer_current_policy();
    IF plan.id IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.legal_documents WHERE id=policy.terms_id AND version=plan.payload->>'termsVersion') THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact current published plan and accepted terms required'; END IF;
    INSERT INTO app_private.payments(reference,customer_id,create_request,plan_id,plan_version,price_snapshot,policy_snapshot,created_at,due_at,renewal_of)
      VALUES('pay_'||replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),16),p_user,c.request_id,plan.id,plan.version,
        plan.payload,p_policy,now_at,now_at+((p_policy->>'dueMinutes')::integer*interval '1 minute'),parent.id) RETURNING * INTO payment;
  ELSE
    IF parent.status<>'pending' OR parent.version<>1 OR parent.closed_as IS NOT NULL
      OR EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=parent.id)
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=parent.id)
      OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=parent.id)
      OR kind='payment_expire' AND parent.due_at>now_at THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Only untouched instructions may close'; END IF;
    UPDATE app_private.payments SET closed_as=CASE kind WHEN 'payment_expire' THEN 'expired' ELSE 'cancelled' END,
      close_request=c.request_id,closed_at=clock_timestamp() WHERE id=parent.id RETURNING * INTO payment;
  END IF;
  PERFORM app_private.customer_finish_request(c);
  RETURN jsonb_build_object('state','committed','operation',kind,'requestId',c.request_id,'record',app_private.payment_owned_projection(payment.id));
END;
$function$;
-- Existing provider/manual/staff entrypoints also reject closure; a forged direct call cannot reopen it.
CREATE FUNCTION app_private.payment_open_evidence_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM app_private.payments WHERE id=NEW.payment_id AND closed_as IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Closed instructions cannot accept a new transfer attempt or reconciliation'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payment_open_provider BEFORE INSERT ON app_private.paystack_attempts FOR EACH ROW EXECUTE FUNCTION app_private.payment_open_evidence_guard();
CREATE TRIGGER payment_open_code BEFORE INSERT ON app_private.payment_code_reservations FOR EACH ROW EXECUTE FUNCTION app_private.payment_open_evidence_guard();
CREATE TRIGGER payment_open_billing BEFORE INSERT ON app_private.billing_reconciliations FOR EACH ROW EXECUTE FUNCTION app_private.payment_open_evidence_guard();
REVOKE ALL ON FUNCTION app_private.payment_open_evidence_guard() FROM PUBLIC,anon,authenticated,service_role,
  stratum_payment_customer,stratum_billing,stratum_paystack_checkout,stratum_paystack_webhook;
REVOKE ALL ON FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
