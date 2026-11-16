-- Owned per-agreement receipt choices retained in the existing request ledger. NOT RUN, 2026-11-12.
-- After0047/grants0072; grants0073 restores only the existing customer entrypoint; billing grants stay unchanged.
-- Original policy, reconciliation recipients and one-shot mail attempts remain immutable. No mail is sent here.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.customer_requests ADD COLUMN payment_receipt_preference jsonb;
CREATE UNIQUE INDEX customer_payment_receipt_version ON app_private.customer_requests
  (user_id,(payment_receipt_preference->>'reference'),((payment_receipt_preference->>'version')::integer))
  WHERE payment_receipt_preference IS NOT NULL;

-- No row means the original agreed delivery choice, not an inferred opt-in or marketing consent.
CREATE FUNCTION app_private.payment_receipt_selection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT coalesce((SELECT jsonb_build_object('version',(r.payment_receipt_preference->>'version')::integer,
      'delivery',r.payment_receipt_preference->>'delivery') FROM app_private.customer_requests r
    WHERE r.user_id=p.customer_id AND r.payment_receipt_preference->>'reference'=p.reference
    ORDER BY (r.payment_receipt_preference->>'version')::integer DESC LIMIT 1),
    jsonb_build_object('version',0,'delivery',p.policy_snapshot->>'receiptDelivery'))
  FROM app_private.payments p WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.payment_receipt_request_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; selection jsonb; command jsonb;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.payment_receipt_preference IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Receipt choice evidence retained'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.payment_receipt_preference IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Claim existing request before selecting receipt'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.payment_receipt_preference IS NOT NULL THEN
    IF (to_jsonb(NEW)-'result') IS DISTINCT FROM (to_jsonb(OLD)-'result') OR OLD.result IS NOT NULL
      OR NEW.result IS DISTINCT FROM jsonb_build_object('state','committed','operation','payment_receipt_preference') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Immutable receipt request and exact settlement required'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.payment_receipt_preference IS NULL THEN RETURN NEW; END IF;
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned receipt capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||NEW.user_id::text,0));
  IF (to_jsonb(NEW)-'payment_receipt_preference') IS DISTINCT FROM (to_jsonb(OLD)-'payment_receipt_preference')
    OR NEW.operation IS DISTINCT FROM 'payment_receipt_preference' OR NEW.result IS NOT NULL
    OR jsonb_typeof(NEW.payment_receipt_preference) IS DISTINCT FROM 'object' OR octet_length(NEW.payment_receipt_preference::text)>256
    OR (SELECT count(*) FROM jsonb_object_keys(NEW.payment_receipt_preference))<>3
    OR NOT(NEW.payment_receipt_preference ?& ARRAY['reference','version','delivery'])
    OR jsonb_typeof(NEW.payment_receipt_preference->'reference') IS DISTINCT FROM 'string'
    OR NEW.payment_receipt_preference->>'reference' !~ '^pay_[a-f0-9]{48}$'
    OR jsonb_typeof(NEW.payment_receipt_preference->'version') IS DISTINCT FROM 'number'
    OR NEW.payment_receipt_preference->>'version' !~ '^[1-9][0-9]{0,2}$'
    OR (NEW.payment_receipt_preference->>'version')::integer>100
    OR jsonb_typeof(NEW.payment_receipt_preference->'delivery') IS DISTINCT FROM 'string'
    OR NEW.payment_receipt_preference->>'delivery' NOT IN('account_only','verified_email') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded receipt choice required'; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE customer_id=NEW.user_id AND reference=NEW.payment_receipt_preference->>'reference' FOR UPDATE;
  selection:=app_private.payment_receipt_selection(payment.id);
  command:=jsonb_build_object('kind','payment_receipt_preference','requestId',NEW.request_id,'reference',payment.reference,
    'version',(NEW.payment_receipt_preference->>'version')::integer-1,'delivery',NEW.payment_receipt_preference->>'delivery');
  IF payment.id IS NULL OR payment.closed_as IS NOT NULL OR selection IS NULL
    OR (NEW.payment_receipt_preference->>'version')::integer<>(selection->>'version')::integer+1
    OR NEW.payment_receipt_preference->>'delivery'=selection->>'delivery'
    OR NEW.digest IS DISTINCT FROM encode(sha256(convert_to(command::text,'UTF8')),'hex')
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id)
    OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts WHERE payment_id=payment.id)
    OR NEW.payment_receipt_preference->>'delivery'='verified_email' AND (payment.policy_snapshot->>'receiptDelivery'<>'verified_email'
      OR NOT EXISTS(SELECT 1 FROM app_private.customers c JOIN app_auth_bridge.users u ON u.id=c.id WHERE c.id=NEW.user_id
        AND c.email=u.email AND NOT c.is_test AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at<=clock_timestamp()
        AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()))) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current owned choice before reconciliation only'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payment_receipt_request BEFORE INSERT OR UPDATE OR DELETE ON app_private.customer_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.payment_receipt_request_guard();
CREATE TRIGGER payment_receipt_no_truncate BEFORE TRUNCATE ON app_private.customer_requests
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.payment_receipt_request_complete() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE retained app_private.customer_requests; command jsonb;
BEGIN
  IF NEW.payment_receipt_preference IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO retained FROM app_private.customer_requests WHERE user_id=NEW.user_id AND request_id=NEW.request_id;
  command:=jsonb_build_object('kind','payment_receipt_preference','requestId',NEW.request_id,
    'reference',NEW.payment_receipt_preference->>'reference','version',(NEW.payment_receipt_preference->>'version')::integer-1,
    'delivery',NEW.payment_receipt_preference->>'delivery');
  IF retained.payment_receipt_preference IS DISTINCT FROM NEW.payment_receipt_preference
    OR retained.operation IS DISTINCT FROM 'payment_receipt_preference'
    OR retained.digest IS DISTINCT FROM encode(sha256(convert_to(command::text,'UTF8')),'hex')
    OR retained.result IS DISTINCT FROM jsonb_build_object('state','committed','operation','payment_receipt_preference')
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=NEW.user_id AND target_id=NEW.user_id
      AND operation='customer.payment_receipt_preference' AND correlation_id=NEW.request_id AND outcome='committed'
      AND recorded_at>=transaction_timestamp() AND recorded_at<=clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained receipt choice request and audit required'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER payment_receipt_complete AFTER UPDATE ON app_private.customer_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.payment_receipt_request_complete();

CREATE OR REPLACE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.payment_agreement_projection(p.id)||app_private.paystack_owned_projection(p.id)||jsonb_build_object(
    'status',coalesce(r.decision,p.closed_as,p.status),'version',CASE WHEN r.payment_id IS NOT NULL OR p.closed_as IS NOT NULL THEN 3 ELSE p.version END,
    'allowedMethods',app_private.payment_agreed_methods(p.id),'receiptPreference',app_private.payment_receipt_selection(p.id),
    'subscription',CASE WHEN r.decision='confirmed' THEN jsonb_build_object('startsAt',r.period_starts_at,'endsAt',r.period_ends_at) ELSE NULL END)
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
ALTER FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb) RENAME TO payment_customer_before_receipt;
CREATE FUNCTION app_private.payment_customer_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_policy jsonb) RETURNS jsonb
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
  IF p_command->>'kind' IS DISTINCT FROM 'payment_receipt_preference' THEN
    reply:=app_private.payment_customer_before_receipt(p_user,p_session,p_email,p_expiry,p_command,p_policy);
    -- Old creation/renewal replay helpers intentionally omit later projections. Receipt choice is originally version0.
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

-- Reuse the existing reconciliation core; only receipt selection changes. MFA/financial comparisons stay intact.
CREATE OR REPLACE FUNCTION app_private.billing_reconciliation_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; payment app_private.payments; target_customer uuid; verified timestamptz; observed timestamptz; delivery text;
BEGIN
  own_session:=app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>4096
    OR jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded billing change required'; END IF;
  SELECT customer_id INTO target_customer FROM app_private.payments WHERE reference=p_command->>'reference';
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Billing record unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO payment FROM app_private.payments WHERE reference=p_command->>'reference' FOR UPDATE;
  IF EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Reconciliation already retained'; END IF;
  PERFORM app_private.validate_billing_comparison(payment,p_actor,p_command,p_rule);
  delivery:=app_private.payment_receipt_selection(payment.id)->>'delivery';
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own billing verification required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,billing_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'billing.'||(p_command->>'kind'),payment.reference,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.billing_reconciliations(payment_id,customer_id,decision,actor_id,challenge_id,command,recorded_at,period_starts_at,period_ends_at,period_rule,notice_state,recipient_email)
    VALUES(payment.id,payment.customer_id,CASE p_command->>'kind' WHEN 'confirm' THEN 'confirmed' WHEN 'activate_paystack' THEN 'confirmed' ELSE 'rejected' END,p_actor,p_challenge,p_command,observed,
      (p_command->>'periodStartsAt')::timestamptz,(p_command->>'periodEndsAt')::timestamptz,p_rule,
      CASE delivery WHEN 'verified_email' THEN 'queued' ELSE 'account_only' END,
      CASE WHEN delivery='verified_email' THEN (SELECT email FROM app_private.customers WHERE id=payment.customer_id) ELSE NULL END);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'billing.'||(p_command->>'kind'),payment.id,'committed',jsonb_build_object('version',3));
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  RETURN jsonb_build_object('state','committed','operation',p_command->>'kind','evidence',app_private.billing_record_projection(payment.id));
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.guard_billing_reconciliation() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions;
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=NEW.payment_id;
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,NEW.actor_id,proof.auth_session_id,true);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  IF payment.id IS NULL OR NEW.customer_id IS DISTINCT FROM payment.customer_id
    OR NEW.notice_state IS DISTINCT FROM (CASE app_private.payment_receipt_selection(payment.id)->>'delivery' WHEN 'verified_email' THEN 'queued' ELSE 'account_only' END)
    OR NEW.notice_state='queued' AND NOT EXISTS(SELECT 1 FROM app_private.customers c JOIN app_auth_bridge.users u ON u.id=c.id
      WHERE c.id=payment.customer_id AND c.email=NEW.recipient_email AND u.email=NEW.recipient_email
        AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at<=clock_timestamp() AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()))
    OR NEW.decision IS DISTINCT FROM (CASE NEW.command->>'kind' WHEN 'confirm' THEN 'confirmed' WHEN 'activate_paystack' THEN 'confirmed' WHEN 'reject' THEN 'rejected' END)
    OR proof.user_id IS DISTINCT FROM NEW.actor_id OR proof.factor_id IS DISTINCT FROM own_session.auth_factor_id
    OR proof.target_key IS DISTINCT FROM payment.reference OR proof.operation IS DISTINCT FROM 'billing.'||(NEW.command->>'kind')
    OR proof.billing_command_digest IS DISTINCT FROM encode(sha256(convert_to(NEW.command::text,'UTF8')),'hex')
    OR proof.verified_at<=clock_timestamp()-interval '60 seconds' OR proof.verified_at>clock_timestamp()
    OR NEW.recorded_at>clock_timestamp() OR NEW.recorded_at<=clock_timestamp()-interval '10 seconds'
    OR NEW.period_starts_at IS DISTINCT FROM (NEW.command->>'periodStartsAt')::timestamptz
    OR NEW.period_ends_at IS DISTINCT FROM (NEW.command->>'periodEndsAt')::timestamptz THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact immutable reconciliation evidence required'; END IF;
  PERFORM app_private.validate_billing_comparison(payment,NEW.actor_id,NEW.command,NEW.period_rule);
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.guard_billing_final(p_row app_private.billing_reconciliations) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions; observed timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=p_row.payment_id;
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=p_row.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,p_row.actor_id,proof.auth_session_id,true);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  IF payment.id IS NULL OR proof.challenge_id IS NULL OR p_row.customer_id IS DISTINCT FROM payment.customer_id
    OR proof.user_id IS DISTINCT FROM p_row.actor_id OR proof.factor_id IS DISTINCT FROM own_session.auth_factor_id
    OR proof.target_key IS DISTINCT FROM payment.reference OR proof.operation IS DISTINCT FROM 'billing.'||(p_row.command->>'kind')
    OR proof.billing_command_digest IS DISTINCT FROM encode(sha256(convert_to(p_row.command::text,'UTF8')),'hex')
    OR proof.verified_at IS NULL OR NOT isfinite(proof.verified_at) OR proof.verified_at<=observed-interval '60 seconds' OR proof.verified_at>observed
    OR proof.expires_at IS NULL OR NOT isfinite(proof.expires_at) OR proof.expires_at<=observed
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges c JOIN app_auth_bridge.mfa_factors f ON f.id=c.factor_id
      WHERE c.id=proof.challenge_id AND c.factor_id=proof.factor_id AND c.verified_at=proof.verified_at
        AND f.user_id=p_row.actor_id AND f.factor_type='totp' AND f.status='verified')
    OR p_row.decision IS DISTINCT FROM (CASE p_row.command->>'kind' WHEN 'confirm' THEN 'confirmed' WHEN 'activate_paystack' THEN 'confirmed' WHEN 'reject' THEN 'rejected' END)
    OR p_row.period_starts_at IS DISTINCT FROM (p_row.command->>'periodStartsAt')::timestamptz
    OR p_row.period_ends_at IS DISTINCT FROM (p_row.command->>'periodEndsAt')::timestamptz
    OR p_row.notice_state IS DISTINCT FROM (CASE app_private.payment_receipt_selection(payment.id)->>'delivery' WHEN 'verified_email' THEN 'queued' ELSE 'account_only' END)
    OR p_row.notice_state='queued' AND NOT EXISTS(SELECT 1 FROM app_private.customers c JOIN app_auth_bridge.users u ON u.id=c.id
      WHERE c.id=payment.customer_id AND c.email=p_row.recipient_email AND u.email=p_row.recipient_email
        AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at<=observed AND (u.banned_until IS NULL OR u.banned_until<=observed))
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events a WHERE a.actor_id=p_row.actor_id AND a.target_id=p_row.payment_id
      AND a.operation='billing.'||(p_row.command->>'kind') AND a.outcome='committed' AND a.safe_details=jsonb_build_object('version',3)
      AND a.recorded_at>=p_row.recorded_at AND a.recorded_at<=observed) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact final billing proof period recipient and audit required'; END IF;
  PERFORM app_private.validate_billing_comparison(payment,p_row.actor_id,p_row.command,p_row.period_rule);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.payment_receipt_selection(uuid),app_private.payment_receipt_request_guard(),app_private.payment_receipt_request_complete(),
  app_private.payment_owned_projection(uuid),
  app_private.payment_customer_before_receipt(uuid,uuid,text,timestamptz,jsonb,jsonb),app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb),
  app_private.billing_reconciliation_change(text,uuid,uuid,jsonb,uuid,uuid,text),app_private.guard_billing_reconciliation(),app_private.guard_billing_final(app_private.billing_reconciliations)
  FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer,stratum_billing,stratum_billing_delivery,stratum_billing_evidence,stratum_paystack_checkout,stratum_paystack_webhook;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
