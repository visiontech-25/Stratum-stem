-- Durable one-shot Paystack attempt and authenticated event evidence after0041/grants0065 and0066. NOT RUN.
-- A verified provider transfer is retained separately from staff-reviewed subscription activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.paystack_attempts (
  payment_id uuid PRIMARY KEY REFERENCES app_private.payments(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  provider_reference text NOT NULL UNIQUE CHECK(provider_reference ~ '^ps-[a-f0-9]{48}$'),
  domain text NOT NULL CHECK(domain IN('live','test')),
  channels jsonb NOT NULL CHECK(jsonb_typeof(channels)='array' AND jsonb_array_length(channels) BETWEEN 1 AND 2),
  recipient_email text NOT NULL CHECK(length(recipient_email) BETWEEN 3 AND 254),
  attempted_at timestamptz NOT NULL CHECK(isfinite(attempted_at)),
  checkout_url text, initialized_at timestamptz,
  success jsonb, verified_at timestamptz,
  transaction_id numeric(20,0) UNIQUE CHECK(transaction_id>0 AND transaction_id<=18446744073709551615),
  FOREIGN KEY(customer_id,request_id) REFERENCES app_private.customer_requests(user_id,request_id) ON DELETE RESTRICT,
  CHECK((checkout_url IS NULL AND initialized_at IS NULL) OR (checkout_url ~ '^https://checkout\.paystack\.com/[A-Za-z0-9_-]{1,200}$'
    AND checkout_url IS NOT NULL AND initialized_at IS NOT NULL AND isfinite(initialized_at) AND initialized_at>=attempted_at)),
  CHECK((success IS NULL AND verified_at IS NULL AND transaction_id IS NULL) OR (success IS NOT NULL AND verified_at IS NOT NULL
    AND transaction_id IS NOT NULL AND jsonb_typeof(success)='object' AND octet_length(success::text)<=4096 AND isfinite(verified_at) AND verified_at>=attempted_at)),
  UNIQUE(customer_id,request_id)
);
CREATE TABLE app_private.paystack_events (
  digest text PRIMARY KEY CHECK(digest ~ '^[a-f0-9]{64}$'),
  payment_id uuid NOT NULL REFERENCES app_private.paystack_attempts(payment_id) ON DELETE RESTRICT,
  received_at timestamptz NOT NULL CHECK(isfinite(received_at)),
  verified_at timestamptz CHECK(verified_at IS NULL OR isfinite(verified_at) AND verified_at>=received_at)
);
CREATE INDEX paystack_events_pending ON app_private.paystack_events(received_at,payment_id) WHERE verified_at IS NULL;
ALTER TABLE app_private.paystack_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.paystack_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.paystack_attempts,app_private.paystack_events FROM PUBLIC,anon,authenticated,service_role,
  stratum_paystack_checkout,stratum_paystack_webhook,stratum_billing,stratum_payment_customer;
CREATE FUNCTION app_private.require_paystack_runtime(p_role text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF p_role IS NULL OR p_role NOT IN('stratum_paystack_checkout','stratum_paystack_webhook') OR current_setting('role') IS DISTINCT FROM p_role
    OR session_user=current_user OR NOT pg_has_role(session_user,p_role,'MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed provider capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
END;
$function$;
CREATE FUNCTION app_private.paystack_expectation(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('reference',a.provider_reference,'amountMinor',p.price_snapshot->'amountMinor','email',a.recipient_email,
    'domain',a.domain,'channels',a.channels,'createdAt',p.created_at,'dueAt',p.due_at)
  FROM app_private.payments p JOIN app_private.paystack_attempts a ON a.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.guard_paystack_attempt() RETURNS trigger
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
      OR NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=NEW.customer_id AND request_id=NEW.request_id
        AND operation='paystack_initialize' AND result IS NULL)
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=NEW.payment_id)
      OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=NEW.payment_id)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.channels) channel WHERE jsonb_typeof(channel) IS DISTINCT FROM 'string'
        OR channel NOT IN('"card"'::jsonb,'"mobile_money"'::jsonb))
      OR (SELECT count(DISTINCT channel) FROM jsonb_array_elements_text(NEW.channels) channel)<>jsonb_array_length(NEW.channels)
      OR NOT EXISTS(SELECT 1 FROM app_private.customers c JOIN app_auth_bridge.users u ON u.id=c.id
        WHERE c.id=NEW.customer_id AND NOT c.is_test AND c.email=NEW.recipient_email AND u.email=NEW.recipient_email
          AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at<=clock_timestamp() AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()))
      OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=NEW.customer_id) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned real-customer one-shot attempt required'; END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['checkout_url','initialized_at','success','verified_at','transaction_id'])
      IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['checkout_url','initialized_at','success','verified_at','transaction_id']) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Provider attempt prefix is immutable'; END IF;
    IF current_setting('role')='stratum_paystack_checkout' THEN
      IF OLD.checkout_url IS NOT NULL OR NEW.checkout_url IS NULL OR NEW.initialized_at IS NULL
        OR NEW.initialized_at>clock_timestamp() OR NEW.initialized_at<=clock_timestamp()-interval '10 seconds'
        OR NEW.success IS DISTINCT FROM OLD.success OR NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.transaction_id IS DISTINCT FROM OLD.transaction_id THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One exact initialization acknowledgement required'; END IF;
    ELSE
      IF OLD.success IS NOT NULL OR NEW.success IS NULL OR NEW.verified_at IS NULL OR NEW.transaction_id IS NULL
        OR NEW.checkout_url IS DISTINCT FROM OLD.checkout_url OR NEW.initialized_at IS DISTINCT FROM OLD.initialized_at
        OR NEW.verified_at>clock_timestamp() OR NEW.verified_at<=clock_timestamp()-interval '10 seconds' THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One immutable provider verification required'; END IF;
      PERFORM app_private.validate_paystack_success(NEW.payment_id,NEW.success);
      IF NEW.transaction_id IS DISTINCT FROM (NEW.success->>'transactionId')::numeric THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Unique transaction must match retained evidence'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER paystack_attempt_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.paystack_attempts FOR EACH ROW EXECUTE FUNCTION app_private.guard_paystack_attempt();
CREATE TRIGGER paystack_attempt_no_truncate BEFORE TRUNCATE ON app_private.paystack_attempts FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.validate_paystack_success(p_id uuid,p_evidence jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.paystack_attempts; paid timestamptz;
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=p_id;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=p_id;
  IF payment.id IS NULL OR attempt.payment_id IS NULL OR p_evidence IS NULL OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Native-bound evidence object required'; END IF;
  IF octet_length(p_evidence::text)>4096
    OR (SELECT count(*) FROM jsonb_object_keys(p_evidence))<>8
    OR NOT(p_evidence ?& ARRAY['reference','transactionId','amountMinor','currency','email','domain','channel','paidAt'])
    OR EXISTS(SELECT 1 FROM jsonb_each(p_evidence) field WHERE field.key<>'amountMinor' AND jsonb_typeof(field.value) IS DISTINCT FROM 'string')
    OR jsonb_typeof(p_evidence->'amountMinor') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact typed provider evidence required'; END IF;
  IF p_evidence->>'reference' IS DISTINCT FROM attempt.provider_reference OR p_evidence->>'domain' IS DISTINCT FROM attempt.domain
    OR p_evidence->'amountMinor' IS DISTINCT FROM payment.price_snapshot->'amountMinor' OR p_evidence->>'currency' IS DISTINCT FROM 'KES'
    OR p_evidence->>'email' IS DISTINCT FROM attempt.recipient_email OR NOT(attempt.channels ? (p_evidence->>'channel'))
    OR jsonb_typeof(p_evidence->'transactionId') IS DISTINCT FROM 'string' OR p_evidence->>'transactionId' !~ '^[1-9][0-9]{0,19}$'
    OR (p_evidence->>'transactionId')::numeric>18446744073709551615
    OR jsonb_typeof(p_evidence->'paidAt') IS DISTINCT FROM 'string' OR length(p_evidence->>'paidAt')>64
    OR p_evidence->>'paidAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Independent exact provider success required'; END IF;
  paid:=(p_evidence->>'paidAt')::timestamptz;
  IF payment.id IS NULL OR attempt.payment_id IS NULL OR NOT isfinite(paid) OR paid<payment.created_at OR paid>clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finite native-bound transfer evidence required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.guard_paystack_event() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Authenticated event digest retained'; END IF;
  PERFORM app_private.require_paystack_runtime('stratum_paystack_webhook');
  IF TG_OP='INSERT' THEN
    IF NEW.received_at>clock_timestamp() OR NEW.received_at<=clock_timestamp()-interval '10 seconds' OR NEW.verified_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh authenticated event required'; END IF;
  ELSIF (to_jsonb(NEW)-'verified_at') IS DISTINCT FROM (to_jsonb(OLD)-'verified_at') OR OLD.verified_at IS NOT NULL OR NEW.verified_at IS NULL
    OR NEW.verified_at>clock_timestamp() OR NEW.verified_at<=clock_timestamp()-interval '10 seconds'
    OR NOT EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=NEW.payment_id AND success IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained exact provider success required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER paystack_event_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.paystack_events FOR EACH ROW EXECUTE FUNCTION app_private.guard_paystack_event();
CREATE TRIGGER paystack_event_no_truncate BEFORE TRUNCATE ON app_private.paystack_events FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.paystack_attempt_complete() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE attempt app_private.paystack_attempts; event app_private.paystack_events; target_id uuid;
BEGIN
  IF TG_TABLE_NAME='paystack_attempts' THEN target_id:=NEW.payment_id;
  ELSE
    SELECT * INTO event FROM app_private.paystack_events WHERE digest=NEW.digest;
    target_id:=event.payment_id;
  END IF;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=target_id;
  IF attempt.payment_id IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.customer_requests r
    WHERE r.user_id=attempt.customer_id AND r.request_id=attempt.request_id AND r.operation='paystack_initialize'
      AND r.result=jsonb_build_object('state','committed','operation','paystack_initialize'))
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events a WHERE a.actor_id=attempt.customer_id
      AND a.target_id=attempt.customer_id AND a.correlation_id=attempt.request_id AND a.operation='customer.paystack_initialize'
      AND a.outcome='committed' AND a.recorded_at>=attempt.attempted_at AND a.recorded_at<=clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Committed native attempt request and audit required'; END IF;
  IF attempt.checkout_url IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.audit_events a WHERE a.target_id=attempt.payment_id
    AND a.operation='billing.paystack_initialized' AND a.outcome='committed' AND a.safe_details=jsonb_build_object('state','checkout_ready')
    AND a.recorded_at>=attempt.initialized_at AND a.recorded_at<=clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Initialization acknowledgement audit required'; END IF;
  IF attempt.success IS NOT NULL THEN
    PERFORM app_private.validate_paystack_success(attempt.payment_id,attempt.success);
    IF attempt.transaction_id IS DISTINCT FROM (attempt.success->>'transactionId')::numeric
      OR NOT EXISTS(SELECT 1 FROM app_private.audit_events a WHERE a.target_id=attempt.payment_id
        AND a.operation='billing.paystack_verified' AND a.outcome='committed' AND a.safe_details=jsonb_build_object('state','verified_transfer')
        AND a.recorded_at>=attempt.verified_at AND a.recorded_at<=clock_timestamp())
      OR NOT EXISTS(SELECT 1 FROM app_private.paystack_events e WHERE e.payment_id=attempt.payment_id AND e.verified_at>=attempt.verified_at) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained transaction event and audit required'; END IF;
  END IF;
  IF event.verified_at IS NOT NULL AND (attempt.success IS NULL OR event.verified_at<attempt.verified_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Verified event requires retained transfer evidence'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER paystack_attempt_complete AFTER INSERT OR UPDATE ON app_private.paystack_attempts DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.paystack_attempt_complete();
CREATE CONSTRAINT TRIGGER paystack_event_complete AFTER INSERT OR UPDATE ON app_private.paystack_events DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.paystack_attempt_complete();
CREATE OR REPLACE FUNCTION app_private.payment_allows_manual_submission(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT EXISTS(SELECT 1 FROM app_private.payments WHERE id=p_id AND status='pending')
    AND NOT EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=p_id);
$function$;
CREATE FUNCTION app_private.paystack_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE WHEN a.payment_id IS NULL THEN jsonb_build_object('method','mpesa_till','providerState',NULL)
    ELSE jsonb_build_object('method','paystack','providerState',CASE WHEN a.success IS NOT NULL THEN 'verified_transfer'
      WHEN a.checkout_url IS NOT NULL THEN 'checkout_ready' ELSE 'attempted_unknown' END) END
  FROM app_private.payments p LEFT JOIN app_private.paystack_attempts a ON a.payment_id=p.id WHERE p.id=p_id;
$function$;
-- Replace this nongranted projection in place: original agreement/replay receipts keep their authority.
CREATE OR REPLACE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.payment_agreement_projection(p.id)||app_private.paystack_owned_projection(p.id)||jsonb_build_object(
    'status',coalesce(r.decision,p.status),'version',CASE WHEN r.payment_id IS NULL THEN p.version ELSE 3 END,
    'subscription',CASE WHEN r.decision='confirmed' THEN jsonb_build_object('startsAt',r.period_starts_at,'endsAt',r.period_ends_at) ELSE NULL END)
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_blocks_creation(p_id uuid,p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=p.id)
    AND (p.status='submitted' OR p.due_at>p_now OR EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=p.id))
  FROM app_private.payments p WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.paystack_checkout_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_domain text,p_channels jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; payment app_private.payments; attempt app_private.paystack_attempts; first_claim boolean;
BEGIN
  PERFORM app_private.require_paystack_runtime('stratum_paystack_checkout');
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Owned checkout object required'; END IF;
  IF octet_length(p_command::text)>512
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ?& ARRAY['kind','reference','requestId','version'])
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR p_command->>'kind' IS DISTINCT FROM 'paystack_initialize'
    OR jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$'
    OR jsonb_typeof(p_command->'requestId') IS DISTINCT FROM 'string' OR p_command->>'requestId' !~ '^[a-f0-9-]{36}$'
    OR p_command->'version' IS DISTINCT FROM '1'::jsonb OR p_domain IS NULL OR p_domain NOT IN('live','test')
    OR p_channels IS NULL OR jsonb_typeof(p_channels) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned checkout command required'; END IF;
  IF jsonb_array_length(p_channels) NOT BETWEEN 1 AND 2
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_channels) channel WHERE jsonb_typeof(channel) IS DISTINCT FROM 'string'
      OR channel NOT IN('"card"'::jsonb,'"mobile_money"'::jsonb))
    OR (SELECT count(DISTINCT channel) FROM jsonb_array_elements(p_channels) channel)<>jsonb_array_length(p_channels) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed unique provider channels required'; END IF;
  c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry; c.operation:='paystack_initialize';
  c.request_id:=(p_command->>'requestId')::uuid; c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF c.request_id IS NULL OR p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical request required'; END IF;
  PERFORM app_private.customer_require_owned(c,true);
  SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned agreement required'; END IF;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=payment.id;
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Request bound exhausted'; END IF;
  first_claim:=app_private.customer_claim_request(c);
  IF NOT first_claim THEN
    IF attempt.request_id IS DISTINCT FROM c.request_id THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained attempt request required'; END IF;
    RETURN jsonb_build_object('state','retained','reference',payment.reference,'requestId',c.request_id,
      'checkoutUrl',attempt.checkout_url,'providerState',CASE WHEN attempt.success IS NOT NULL THEN 'verified_transfer' WHEN attempt.checkout_url IS NOT NULL THEN 'checkout_ready' ELSE 'attempted_unknown' END);
  END IF;
  IF attempt.payment_id IS NOT NULL OR payment.status<>'pending' OR payment.version<>1 OR payment.due_at<=clock_timestamp()
    OR NOT app_private.payment_allows_manual_submission(payment.id) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='One fresh unsubmitted attempt required'; END IF;
  INSERT INTO app_private.paystack_attempts(payment_id,customer_id,request_id,provider_reference,domain,channels,recipient_email,attempted_at)
    VALUES(payment.id,p_user,c.request_id,'ps-'||replace(gen_random_uuid()::text,'-','')||left(replace(gen_random_uuid()::text,'-',''),16),p_domain,p_channels,p_email,clock_timestamp());
  PERFORM app_private.customer_finish_request(c);
  RETURN jsonb_build_object('state','claimed','reference',payment.reference,'requestId',c.request_id,'expected',app_private.paystack_expectation(payment.id));
END;
$function$;
CREATE FUNCTION app_private.paystack_checkout_accept(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_reference text,p_request uuid,p_checkout text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.paystack_attempts;
BEGIN
  PERFORM app_private.require_paystack_runtime('stratum_paystack_checkout');
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_reference FOR UPDATE;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=payment.id FOR UPDATE;
  IF payment.id IS NULL OR attempt.payment_id IS NULL OR p_request IS NULL OR attempt.request_id IS DISTINCT FROM p_request
    OR attempt.checkout_url IS NOT NULL OR attempt.success IS NOT NULL OR payment.status<>'pending' OR payment.due_at<=clock_timestamp()
    OR p_checkout IS NULL OR p_checkout !~ '^https://checkout\.paystack\.com/[A-Za-z0-9_-]{1,200}$' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact one-shot checkout acknowledgement required'; END IF;
  UPDATE app_private.paystack_attempts SET checkout_url=p_checkout,initialized_at=clock_timestamp() WHERE payment_id=payment.id;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details) VALUES('billing.paystack_initialized',payment.id,'committed',jsonb_build_object('state','checkout_ready'));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  RETURN jsonb_build_object('state','checkout','reference',payment.reference,'requestId',p_request,'checkoutUrl',p_checkout,'providerState','checkout_ready');
END;
$function$;
CREATE FUNCTION app_private.paystack_event_accept(p_reference text,p_digest text,p_domain text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE attempt app_private.paystack_attempts; previous app_private.paystack_events;
BEGIN
  PERFORM app_private.require_paystack_runtime('stratum_paystack_webhook');
  IF p_reference IS NULL OR p_reference !~ '^ps-[a-f0-9]{48}$' OR p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$'
    OR p_domain IS NULL OR p_domain NOT IN('live','test') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Authenticated bounded event required'; END IF;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE provider_reference=p_reference AND domain=p_domain;
  IF attempt.payment_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained provider reference required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||attempt.customer_id::text,0));
  SELECT * INTO previous FROM app_private.paystack_events WHERE digest=p_digest;
  IF previous.digest IS NOT NULL AND previous.payment_id<>attempt.payment_id THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Event digest conflict'; END IF;
  IF previous.digest IS NULL THEN
    IF (SELECT count(*) FROM app_private.paystack_events WHERE payment_id=attempt.payment_id)>=100 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Event evidence bound exhausted'; END IF;
    INSERT INTO app_private.paystack_events(digest,payment_id,received_at) VALUES(p_digest,attempt.payment_id,clock_timestamp());
  END IF;
  RETURN jsonb_build_object('state','event_retained','digest',p_digest,'verified',previous.verified_at IS NOT NULL,
    'expected',app_private.paystack_expectation(attempt.payment_id));
END;
$function$;
CREATE FUNCTION app_private.paystack_event_verify(p_digest text,p_evidence jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE event app_private.paystack_events; attempt app_private.paystack_attempts;
BEGIN
  PERFORM app_private.require_paystack_runtime('stratum_paystack_webhook');
  SELECT * INTO event FROM app_private.paystack_events WHERE digest=p_digest;
  IF event.digest IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Durable authenticated event required'; END IF;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=event.payment_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||attempt.customer_id::text,0));
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=event.payment_id FOR UPDATE;
  SELECT * INTO event FROM app_private.paystack_events WHERE digest=p_digest FOR UPDATE;
  PERFORM app_private.validate_paystack_success(event.payment_id,p_evidence);
  IF attempt.success IS NOT NULL AND attempt.success IS DISTINCT FROM p_evidence THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Immutable verified provider conflict'; END IF;
  IF attempt.success IS NULL THEN
    UPDATE app_private.paystack_attempts SET success=p_evidence,verified_at=clock_timestamp(),transaction_id=(p_evidence->>'transactionId')::numeric WHERE payment_id=event.payment_id;
    INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details) VALUES('billing.paystack_verified',event.payment_id,'committed',jsonb_build_object('state','verified_transfer'));
  END IF;
  IF event.verified_at IS NULL THEN UPDATE app_private.paystack_events SET verified_at=clock_timestamp() WHERE digest=p_digest; END IF;
  RETURN jsonb_build_object('state','transfer_verified','digest',p_digest,'activation','not_recorded');
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_paystack_runtime(text),app_private.paystack_expectation(uuid),app_private.guard_paystack_attempt(),
  app_private.validate_paystack_success(uuid,jsonb),app_private.guard_paystack_event(),app_private.paystack_attempt_complete(),
  app_private.payment_allows_manual_submission(uuid),app_private.paystack_owned_projection(uuid),app_private.payment_owned_projection(uuid),app_private.payment_blocks_creation(uuid,timestamptz),
  app_private.paystack_checkout_operation(uuid,uuid,text,timestamptz,jsonb,text,jsonb),app_private.paystack_checkout_accept(uuid,uuid,text,timestamptz,text,uuid,text),
  app_private.paystack_event_accept(text,text,text),app_private.paystack_event_verify(text,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_paystack_checkout,stratum_paystack_webhook;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
