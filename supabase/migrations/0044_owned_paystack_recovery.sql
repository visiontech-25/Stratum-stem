-- Owned Paystack recovery after0043. NOT RUN, 2026-11-11.
-- Same attempt/event/request stores and two checkout entrypoints. No repeat initialize, charge or period activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.paystack_events ADD COLUMN source text NOT NULL DEFAULT 'webhook' CHECK(source IN('webhook','owned_verification'));
ALTER TABLE app_private.paystack_events ADD COLUMN request_id uuid;
ALTER TABLE app_private.paystack_events ADD CONSTRAINT paystack_event_source CHECK((source='webhook' AND request_id IS NULL)
  OR (source='owned_verification' AND request_id IS NOT NULL));
CREATE UNIQUE INDEX paystack_owned_verification_request ON app_private.paystack_events(payment_id,request_id) WHERE source='owned_verification';
ALTER FUNCTION app_private.paystack_checkout_operation(uuid,uuid,text,timestamptz,jsonb,text,jsonb) RENAME TO paystack_initialize_core;
ALTER FUNCTION app_private.paystack_checkout_accept(uuid,uuid,text,timestamptz,text,uuid,text) RENAME TO paystack_initialize_accept_core;
-- Runtime wrappers remain the only callable boundary; renamed cores lose their inherited grants.
REVOKE ALL ON FUNCTION app_private.paystack_initialize_core(uuid,uuid,text,timestamptz,jsonb,text,jsonb),
  app_private.paystack_initialize_accept_core(uuid,uuid,text,timestamptz,text,uuid,text) FROM stratum_paystack_checkout;
CREATE FUNCTION app_private.paystack_owned_event_digest(p_attempt app_private.paystack_attempts,p_request uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT encode(sha256(convert_to('owned-paystack-verification-v1:'||p_attempt.customer_id::text||':'||p_request::text||':'||r.digest,'UTF8')),'hex')
  FROM app_private.customer_requests r WHERE r.user_id=p_attempt.customer_id AND r.request_id=p_request AND r.operation='paystack_verify'
    AND r.result=jsonb_build_object('state','committed','operation','paystack_verify');
$function$;
CREATE OR REPLACE FUNCTION app_private.guard_paystack_event() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE attempt app_private.paystack_attempts;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Provider evidence retained'; END IF;
  PERFORM app_private.require_paystack_runtime(current_setting('role'));
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=NEW.payment_id;
  IF attempt.payment_id IS NULL OR NEW.source IS DISTINCT FROM (CASE current_setting('role')
    WHEN 'stratum_paystack_webhook' THEN 'webhook' WHEN 'stratum_paystack_checkout' THEN 'owned_verification' END)
    OR NEW.source='owned_verification' AND (NEW.request_id IS NULL OR NEW.digest IS DISTINCT FROM app_private.paystack_owned_event_digest(attempt,NEW.request_id)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact authenticated evidence source required'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.received_at>clock_timestamp() OR NEW.received_at<=clock_timestamp()-interval '10 seconds' OR NEW.verified_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh authenticated evidence required'; END IF;
  ELSIF (to_jsonb(NEW)-'verified_at') IS DISTINCT FROM (to_jsonb(OLD)-'verified_at') OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
    OR NEW.verified_at>clock_timestamp() OR NEW.verified_at<=clock_timestamp()-interval '10 seconds' OR attempt.success IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained exact provider success required';
  END IF;
  RETURN NEW;
END;
$function$;
-- The prefix remains immutable; checkout may record success only through an owned durable verification request.
CREATE OR REPLACE FUNCTION app_private.guard_paystack_attempt() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Provider attempt retained'; END IF;
  PERFORM app_private.require_paystack_runtime(current_setting('role'));
  SELECT * INTO payment FROM app_private.payments WHERE id=NEW.payment_id;
  IF payment.id IS NULL OR payment.customer_id IS DISTINCT FROM NEW.customer_id THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Native provider agreement required'; END IF;
  IF TG_OP='INSERT' THEN
    IF current_setting('role')<>'stratum_paystack_checkout' OR payment.status<>'pending' OR payment.due_at<=clock_timestamp()
      OR NEW.attempted_at>clock_timestamp() OR NEW.attempted_at<=clock_timestamp()-interval '10 seconds'
      OR NEW.checkout_url IS NOT NULL OR NEW.initialized_at IS NOT NULL OR NEW.success IS NOT NULL OR NEW.verified_at IS NOT NULL OR NEW.transaction_id IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=NEW.customer_id AND request_id=NEW.request_id AND operation='paystack_initialize' AND result IS NULL)
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=NEW.payment_id)
      OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=NEW.payment_id)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.channels) channel WHERE jsonb_typeof(channel) IS DISTINCT FROM 'string' OR channel NOT IN('"card"'::jsonb,'"mobile_money"'::jsonb))
      OR (SELECT count(DISTINCT channel) FROM jsonb_array_elements_text(NEW.channels) channel)<>jsonb_array_length(NEW.channels)
      OR NOT EXISTS(SELECT 1 FROM app_private.customers c JOIN app_auth_bridge.users u ON u.id=c.id WHERE c.id=NEW.customer_id AND NOT c.is_test
        AND c.email=NEW.recipient_email AND u.email=NEW.recipient_email AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at<=clock_timestamp()
        AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())) OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=NEW.customer_id) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned real-customer one-shot attempt required'; END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['checkout_url','initialized_at','success','verified_at','transaction_id'])
      IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['checkout_url','initialized_at','success','verified_at','transaction_id']) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Provider attempt prefix is immutable'; END IF;
    IF NEW.success IS NOT DISTINCT FROM OLD.success THEN
      IF current_setting('role')<>'stratum_paystack_checkout' OR OLD.success IS NOT NULL OR OLD.checkout_url IS NOT NULL OR NEW.checkout_url IS NULL
        OR NEW.initialized_at IS NULL OR NEW.initialized_at>clock_timestamp() OR NEW.initialized_at<=clock_timestamp()-interval '10 seconds'
        OR NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.transaction_id IS DISTINCT FROM OLD.transaction_id THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One exact initialization acknowledgement required'; END IF;
    ELSE
      IF OLD.success IS NOT NULL OR NEW.success IS NULL OR NEW.verified_at IS NULL OR NEW.transaction_id IS NULL
        OR NEW.checkout_url IS DISTINCT FROM OLD.checkout_url OR NEW.initialized_at IS DISTINCT FROM OLD.initialized_at
        OR NEW.verified_at>clock_timestamp() OR NEW.verified_at<=clock_timestamp()-interval '10 seconds'
        OR NOT EXISTS(SELECT 1 FROM app_private.paystack_events e WHERE e.payment_id=NEW.payment_id AND e.verified_at IS NULL
          AND e.source=CASE current_setting('role') WHEN 'stratum_paystack_checkout' THEN 'owned_verification' ELSE 'webhook' END) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One immutable source-bound provider verification required'; END IF;
      PERFORM app_private.validate_paystack_success(NEW.payment_id,NEW.success);
      IF NEW.transaction_id IS DISTINCT FROM (NEW.success->>'transactionId')::numeric THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Unique transaction must match retained evidence'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE FUNCTION app_private.paystack_checkout_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_domain text,p_channels jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.paystack_attempts; c app_private.customer_operation_contexts; first_claim boolean; evidence_digest text;
BEGIN
  PERFORM app_private.require_paystack_runtime('stratum_paystack_checkout');
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed checkout object required'; END IF;
  IF p_command->>'kind'='paystack_initialize' THEN
    RETURN app_private.paystack_initialize_core(p_user,p_session,p_email,p_expiry,p_command,p_domain,p_channels);
  END IF;
  IF octet_length(p_command::text)>512 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>4
    OR NOT(p_command ?& ARRAY['kind','reference','requestId','version']) OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
    OR p_command->>'kind' NOT IN('paystack_recover','paystack_verify') OR jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string'
    OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' OR p_command->'version' IS DISTINCT FROM '1'::jsonb
    OR jsonb_typeof(p_command->'requestId') IS DISTINCT FROM 'string' OR p_command->>'requestId' !~ '^[a-f0-9-]{36}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned recovery selection required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry; c.operation:=p_command->>'kind';
  c.request_id:=(p_command->>'requestId')::uuid; c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical recovery request required'; END IF;
  PERFORM app_private.customer_require_owned(c,false);
  SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=payment.id FOR UPDATE;
  IF payment.id IS NULL OR attempt.payment_id IS NULL OR payment.status<>'pending' OR payment.version<>1 OR attempt.domain IS DISTINCT FROM p_domain
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id)
    OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_user AND NOT is_test) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact unreconciled owned provider attempt required'; END IF;
  IF c.operation='paystack_recover' THEN
    IF attempt.success IS NULL AND (attempt.checkout_url IS NULL OR payment.due_at<=clock_timestamp()) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='No unexpired acknowledged checkout link'; END IF;
    PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
    RETURN jsonb_build_object('state','retained','reference',payment.reference,'requestId',c.request_id,
      'checkoutUrl',CASE WHEN attempt.success IS NULL THEN attempt.checkout_url ELSE NULL END,
      'providerState',CASE WHEN attempt.success IS NULL THEN 'checkout_ready' ELSE 'verified_transfer' END);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Request bound exhausted'; END IF;
  first_claim:=app_private.customer_claim_request(c);
  IF first_claim THEN PERFORM app_private.customer_finish_request(c); END IF;
  evidence_digest:=app_private.paystack_owned_event_digest(attempt,c.request_id);
  IF NOT EXISTS(SELECT 1 FROM app_private.paystack_events WHERE digest=evidence_digest) THEN
    IF (SELECT count(*) FROM app_private.paystack_events WHERE payment_id=payment.id)>=100 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Evidence bound exhausted'; END IF;
    INSERT INTO app_private.paystack_events(digest,payment_id,received_at,source,request_id) VALUES(evidence_digest,payment.id,clock_timestamp(),'owned_verification',c.request_id);
  END IF;
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  RETURN jsonb_build_object('state','verification_ready','reference',payment.reference,'requestId',c.request_id,'expected',app_private.paystack_expectation(payment.id));
END;
$function$;
CREATE FUNCTION app_private.paystack_checkout_accept(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_reference text,p_request uuid,p_payload text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.paystack_attempts; retained app_private.customer_requests; evidence jsonb; event_digest text;
BEGIN
  PERFORM app_private.require_paystack_runtime('stratum_paystack_checkout');
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  SELECT * INTO retained FROM app_private.customer_requests WHERE user_id=p_user AND request_id=p_request;
  IF retained.operation='paystack_initialize' THEN
    RETURN app_private.paystack_initialize_accept_core(p_user,p_session,p_email,p_expiry,p_reference,p_request,p_payload);
  END IF;
  SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_reference FOR UPDATE;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=payment.id FOR UPDATE;
  IF payment.id IS NULL OR attempt.payment_id IS NULL OR retained.operation IS DISTINCT FROM 'paystack_verify' OR p_request IS NULL
    OR retained.digest IS DISTINCT FROM encode(sha256(convert_to(jsonb_build_object('kind','paystack_verify','reference',p_reference,'requestId',p_request,'version',1)::text,'UTF8')),'hex')
    OR retained.result IS DISTINCT FROM jsonb_build_object('state','committed','operation','paystack_verify')
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id) OR p_payload IS NULL OR octet_length(p_payload)>4096 THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained owned verification request required'; END IF;
  event_digest:=app_private.paystack_owned_event_digest(attempt,p_request);
  IF NOT EXISTS(SELECT 1 FROM app_private.paystack_events WHERE digest=event_digest AND payment_id=payment.id AND source='owned_verification' AND request_id=p_request) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Committed owned verification evidence required'; END IF;
  evidence:=p_payload::jsonb;
  PERFORM app_private.validate_paystack_success(payment.id,evidence);
  IF attempt.success IS NOT NULL AND attempt.success IS DISTINCT FROM evidence THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Immutable provider conflict'; END IF;
  IF attempt.success IS NULL THEN
    UPDATE app_private.paystack_attempts SET success=evidence,verified_at=clock_timestamp(),transaction_id=(evidence->>'transactionId')::numeric WHERE payment_id=payment.id;
    INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details) VALUES('billing.paystack_verified',payment.id,'committed',jsonb_build_object('state','verified_transfer'));
  END IF;
  UPDATE app_private.paystack_events SET verified_at=clock_timestamp() WHERE digest=event_digest AND verified_at IS NULL;
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  RETURN jsonb_build_object('state','retained','reference',payment.reference,'requestId',p_request,'checkoutUrl',NULL,'providerState','verified_transfer');
END;
$function$;
CREATE FUNCTION app_private.paystack_owned_event_complete() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE event app_private.paystack_events; attempt app_private.paystack_attempts;
BEGIN
  SELECT * INTO event FROM app_private.paystack_events WHERE digest=NEW.digest;
  IF event.source='owned_verification' THEN
    SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=event.payment_id;
    IF event.digest IS DISTINCT FROM app_private.paystack_owned_event_digest(attempt,event.request_id)
      OR NOT EXISTS(SELECT 1 FROM app_private.audit_events a WHERE a.actor_id=attempt.customer_id AND a.target_id=attempt.customer_id
        AND a.operation='customer.paystack_verify' AND a.correlation_id=event.request_id AND a.outcome='committed'
        AND a.recorded_at<=event.received_at AND a.recorded_at<=clock_timestamp()) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Committed owned verification request and audit required'; END IF;
  END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER paystack_owned_event_complete AFTER INSERT OR UPDATE ON app_private.paystack_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.paystack_owned_event_complete();
REVOKE ALL ON FUNCTION app_private.paystack_owned_event_complete(),app_private.paystack_owned_event_digest(app_private.paystack_attempts,uuid),
  app_private.paystack_checkout_operation(uuid,uuid,text,timestamptz,jsonb,text,jsonb),
  app_private.paystack_checkout_accept(uuid,uuid,text,timestamptz,text,uuid,text) FROM PUBLIC,anon,authenticated,service_role,stratum_paystack_checkout,stratum_paystack_webhook,stratum_billing,stratum_payment_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
