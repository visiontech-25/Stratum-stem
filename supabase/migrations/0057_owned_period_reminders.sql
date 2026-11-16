-- Separate owned period-ended reminders after0056. Authored 2026-11-13, NOT RUN.
-- One evidence/outbox store; preference evidence reuses customer_requests. No new role or runtime signature.
-- Renewals remain genuine customer commands. No scheduled debt, charge, payment expiry or financial mutation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

ALTER TABLE app_private.customer_requests ADD COLUMN payment_reminder_preference jsonb;
CREATE UNIQUE INDEX customer_payment_reminder_version ON app_private.customer_requests
  (user_id,(payment_reminder_preference->>'reference'),((payment_reminder_preference->>'version')::integer))
  WHERE payment_reminder_preference IS NOT NULL;
CREATE TABLE app_private.billing_reminder_attempts (
  payment_id uuid PRIMARY KEY REFERENCES app_private.billing_reconciliations(payment_id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  operation text NOT NULL DEFAULT 'period_ended' CHECK(operation='period_ended'),
  preference_request uuid NOT NULL, preference_version integer NOT NULL CHECK(preference_version BETWEEN 1 AND 99),
  recipient_email text NOT NULL CHECK(length(recipient_email) BETWEEN 3 AND 254 AND recipient_email ~ '^[!-~]+$'),
  period_starts_at timestamptz NOT NULL, period_ends_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  attempt_id uuid NOT NULL UNIQUE, attempted_at timestamptz NOT NULL, dispatch_at timestamptz,
  state text NOT NULL DEFAULT 'attempted_unknown' CHECK(state IN('attempted_unknown','provider_accepted')),
  provider_id uuid UNIQUE, accepted_at timestamptz,
  evidence_provider_id uuid UNIQUE, evidence_state text CHECK(evidence_state IN('provider_accepted','provider_delivered','failed','bounced','complained')),
  delivery_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  FOREIGN KEY(customer_id,preference_request) REFERENCES app_private.customer_requests(user_id,request_id) ON DELETE RESTRICT,
  UNIQUE(customer_id,period_starts_at,period_ends_at,operation),
  CHECK(isfinite(period_starts_at) AND isfinite(period_ends_at) AND period_ends_at>period_starts_at
    AND isfinite(expires_at) AND expires_at=period_ends_at+interval '604800 seconds'
    AND isfinite(attempted_at) AND attempted_at>=period_ends_at AND attempted_at<expires_at
    AND (dispatch_at IS NULL OR isfinite(dispatch_at) AND dispatch_at>=attempted_at AND dispatch_at<expires_at)),
  CHECK((state='attempted_unknown' AND provider_id IS NULL AND accepted_at IS NULL)
    OR (state='provider_accepted' AND provider_id IS NOT NULL AND accepted_at IS NOT NULL AND dispatch_at IS NOT NULL
      AND isfinite(accepted_at) AND accepted_at>=dispatch_at)),
  CHECK(jsonb_typeof(delivery_events)='array' AND jsonb_array_length(delivery_events)<=128 AND octet_length(delivery_events::text)<=65536
    AND ((evidence_provider_id IS NULL AND evidence_state IS NULL AND delivery_events='[]'::jsonb)
      OR (evidence_provider_id IS NOT NULL AND evidence_state IS NOT NULL AND dispatch_at IS NOT NULL AND jsonb_array_length(delivery_events)>0))
    AND (provider_id IS NULL OR evidence_provider_id IS NULL OR provider_id=evidence_provider_id))
);
CREATE INDEX billing_reminder_event_ids ON app_private.billing_reminder_attempts USING gin(delivery_events jsonb_path_ops);
CREATE INDEX billing_reminder_period_candidates ON app_private.billing_reconciliations(period_ends_at,payment_id) WHERE decision='confirmed';
ALTER TABLE app_private.billing_reminder_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.billing_reminder_attempts FROM PUBLIC,anon,authenticated,service_role,
  stratum_payment_customer,stratum_billing,stratum_billing_delivery,stratum_billing_evidence;

-- Only completed explicit choices count. No historical receipt/policy/marketing value is a reminder opt-in.
-- Version100 is permanently account-only; the bounded history always leaves a final withdrawal slot.
CREATE FUNCTION app_private.payment_reminder_selection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT coalesce((SELECT jsonb_build_object('version',(r.payment_reminder_preference->>'version')::integer,
    'delivery',r.payment_reminder_preference->>'delivery') FROM app_private.customer_requests r
    WHERE r.user_id=p.customer_id AND r.payment_reminder_preference->>'reference'=p.reference
      AND r.operation='payment_reminder_preference' AND r.result=jsonb_build_object('state','committed','operation',r.operation)
    ORDER BY (r.payment_reminder_preference->>'version')::integer DESC LIMIT 1),jsonb_build_object('version',0,'delivery','account_only'))
  FROM app_private.payments p WHERE p.id=p_id;
$function$;

-- Returns the current verified native recipient only for an eligible real owned reviewed period.
-- p_now is a native finite observation; seven days is604800 UTC seconds, not local calendar-day arithmetic.
-- This is not a permission to send: the exact separate choice and one-use dispatch release are also required.
CREATE FUNCTION app_private.payment_reminder_email(p_id uuid,p_now timestamptz) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; reconciliation app_private.billing_reconciliations;
  policy app_private.customer_policies; active jsonb; recipient text;
BEGIN
  IF p_now IS NULL OR NOT isfinite(p_now) THEN RETURN NULL; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=p_id;
  SELECT * INTO reconciliation FROM app_private.billing_reconciliations WHERE payment_id=p_id AND decision='confirmed';
  IF payment.id IS NULL OR reconciliation.payment_id IS NULL OR payment.closed_as IS NOT NULL
    OR reconciliation.period_ends_at+interval '604800 seconds'<=p_now
    OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=payment.customer_id)
    OR EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=p_id AND (domain<>'live' OR success IS NULL))
    OR EXISTS(SELECT 1 FROM app_private.payments WHERE renewal_of=p_id)
    OR EXISTS(SELECT 1 FROM app_private.payments other WHERE other.customer_id=payment.customer_id AND other.plan_id=payment.plan_id
      AND other.id<>p_id AND (other.created_at>payment.created_at OR app_private.payment_blocks_creation(other.id,p_now)))
    OR NOT EXISTS(SELECT 1 FROM app_private.plan_publications WHERE id=payment.plan_id)
    OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts a JOIN app_private.payments p ON p.id=a.payment_id
      WHERE p.customer_id=payment.customer_id AND a.evidence_state IN('failed','bounced','complained'))
    OR EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts WHERE customer_id=payment.customer_id AND evidence_state IN('failed','bounced','complained')) THEN
    RETURN NULL;
  END IF;
  active:=app_private.billing_settings_active();
  IF active IS NULL OR NOT coalesce((active->>'renewalEnabled')::boolean,false)
    OR NOT(coalesce((active->>'manualEnabled')::boolean,false) OR coalesce((active->>'paystackEnabled')::boolean,false)) THEN RETURN NULL; END IF;
  policy:=app_private.customer_current_policy();
  IF policy.version IS NULL OR NOT app_private.customer_terms_current(payment.customer_id,policy)
    OR NOT EXISTS(SELECT 1 FROM app_private.customer_eligibility e WHERE e.user_id=payment.customer_id
      AND e.policy_version=policy.version AND e.basis=policy.eligibility_mode AND length(e.approved_reference)>0
      AND isfinite(e.verified_at) AND isfinite(e.expires_at) AND e.verified_at<=p_now AND e.expires_at>p_now AND e.revoked_at IS NULL) THEN RETURN NULL; END IF;
  SELECT c.email INTO recipient FROM app_private.customers c JOIN app_auth_bridge.users u ON u.id=c.id
    WHERE c.id=payment.customer_id AND NOT c.is_test AND c.email=u.email AND length(c.email) BETWEEN 3 AND 254 AND c.email ~ '^[!-~]+$'
      AND u.email_confirmed_at IS NOT NULL AND isfinite(u.email_confirmed_at) AND u.email_confirmed_at<=p_now
      AND (u.banned_until IS NULL OR u.banned_until<=p_now);
  RETURN recipient;
END;
$function$;

-- Reminder-only owned display deliberately leaves payment_owned_projection and retained rights pages unchanged.
CREATE FUNCTION app_private.payment_reminder_projection(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; reconciliation app_private.billing_reconciliations; attempt app_private.billing_reminder_attempts;
  choice jsonb; observed timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=p_id;
  SELECT * INTO reconciliation FROM app_private.billing_reconciliations WHERE payment_id=p_id AND decision='confirmed';
  IF payment.id IS NULL OR reconciliation.payment_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned reviewed period required'; END IF;
  SELECT * INTO attempt FROM app_private.billing_reminder_attempts WHERE payment_id=p_id;
  choice:=app_private.payment_reminder_selection(p_id);
  RETURN jsonb_build_object('reference',payment.reference,'preference',choice,'periodStartsAt',reconciliation.period_starts_at,
    'periodEndsAt',reconciliation.period_ends_at,'expiresAt',reconciliation.period_ends_at+interval '604800 seconds',
    'timezone',payment.policy_snapshot->>'timezone',
    'emailChoiceAvailable',(choice->>'version')::integer<99 AND attempt.payment_id IS NULL
      AND app_private.payment_reminder_email(p_id,observed) IS NOT NULL,
    'attempt',CASE WHEN attempt.payment_id IS NULL THEN NULL ELSE jsonb_build_object('state',coalesce(attempt.evidence_state,attempt.state),
      'attemptedAt',attempt.attempted_at) END);
END;
$function$;

CREATE FUNCTION app_private.payment_reminder_request_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; previous jsonb; command jsonb; choice jsonb;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.payment_reminder_preference IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reminder choice evidence retained'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.payment_reminder_preference IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Claim request before reminder choice'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.payment_reminder_preference IS NOT NULL THEN
    IF (to_jsonb(NEW)-'result') IS DISTINCT FROM (to_jsonb(OLD)-'result') OR OLD.result IS NOT NULL
      OR NEW.result IS DISTINCT FROM jsonb_build_object('state','committed','operation','payment_reminder_preference') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Immutable reminder choice and exact settlement required'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.payment_reminder_preference IS NULL THEN RETURN NEW; END IF;
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned reminder choice required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||NEW.user_id::text,0));
  choice:=NEW.payment_reminder_preference;
  IF (to_jsonb(NEW)-'payment_reminder_preference') IS DISTINCT FROM (to_jsonb(OLD)-'payment_reminder_preference')
    OR NEW.operation IS DISTINCT FROM 'payment_reminder_preference' OR NEW.result IS NOT NULL
    OR jsonb_typeof(choice) IS DISTINCT FROM 'object' OR octet_length(choice::text)>1024
    OR (SELECT count(*) FROM jsonb_object_keys(choice))<>4 OR NOT(choice ?& ARRAY['reference','version','delivery','recipientEmail'])
    OR jsonb_typeof(choice->'reference') IS DISTINCT FROM 'string' OR choice->>'reference' !~ '^pay_[a-f0-9]{48}$'
    OR jsonb_typeof(choice->'version') IS DISTINCT FROM 'number' OR choice->>'version' !~ '^[1-9][0-9]{0,2}$'
    OR (choice->>'version')::integer>100 OR jsonb_typeof(choice->'delivery') IS DISTINCT FROM 'string'
    OR choice->>'delivery' NOT IN('account_only','verified_email')
    OR choice->>'delivery'='account_only' AND choice->'recipientEmail' IS DISTINCT FROM 'null'::jsonb
    OR choice->>'delivery'='verified_email' AND (jsonb_typeof(choice->'recipientEmail') IS DISTINCT FROM 'string' OR (choice->>'version')::integer=100) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact separate bounded reminder choice required'; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE customer_id=NEW.user_id AND reference=choice->>'reference' FOR UPDATE;
  previous:=app_private.payment_reminder_selection(payment.id);
  command:=jsonb_build_object('kind','payment_reminder_preference','requestId',NEW.request_id,'reference',choice->>'reference',
    'version',(choice->>'version')::integer-1,'delivery',choice->>'delivery');
  IF payment.id IS NULL OR previous IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id AND decision='confirmed')
    OR (choice->>'version')::integer<>(previous->>'version')::integer+1 OR choice->>'delivery'=previous->>'delivery'
    OR NEW.digest IS DISTINCT FROM encode(sha256(convert_to(command::text,'UTF8')),'hex')
    OR choice->>'delivery'='verified_email' AND (EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts WHERE payment_id=payment.id)
      OR choice->>'recipientEmail' IS DISTINCT FROM app_private.payment_reminder_email(payment.id,clock_timestamp())) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current owned version and independent verified reminder choice required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payment_reminder_request BEFORE INSERT OR UPDATE OR DELETE ON app_private.customer_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.payment_reminder_request_guard();
CREATE FUNCTION app_private.payment_reminder_request_complete() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE retained app_private.customer_requests; command jsonb;
BEGIN
  IF NEW.payment_reminder_preference IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO retained FROM app_private.customer_requests WHERE user_id=NEW.user_id AND request_id=NEW.request_id;
  command:=jsonb_build_object('kind','payment_reminder_preference','requestId',NEW.request_id,
    'reference',NEW.payment_reminder_preference->>'reference','version',(NEW.payment_reminder_preference->>'version')::integer-1,
    'delivery',NEW.payment_reminder_preference->>'delivery');
  IF retained.payment_reminder_preference IS DISTINCT FROM NEW.payment_reminder_preference
    OR retained.operation IS DISTINCT FROM 'payment_reminder_preference'
    OR retained.digest IS DISTINCT FROM encode(sha256(convert_to(command::text,'UTF8')),'hex')
    OR retained.result IS DISTINCT FROM jsonb_build_object('state','committed','operation','payment_reminder_preference')
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=NEW.user_id AND target_id=NEW.user_id
      AND operation='customer.payment_reminder_preference' AND correlation_id=NEW.request_id AND outcome='committed'
      AND recorded_at>=transaction_timestamp() AND recorded_at<=clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Completed exact reminder choice and sanitized audit required'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER payment_reminder_complete AFTER UPDATE ON app_private.customer_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.payment_reminder_request_complete();

-- Current identity always owns the selector. Withdrawal needs neither replacement terms nor active eligibility.
-- The general1000-request admission cap applies to opt-in, not a bounded final withdrawal of existing consent.
CREATE FUNCTION app_private.payment_customer_reminder(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; payment app_private.payments; choice jsonb; retained jsonb; recipient text;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned reminder capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR p_command->>'kind' NOT IN('payment_reminder_read','payment_reminder_preference')
    OR jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned reminder command required'; END IF;
  c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry; c.operation:=p_command->>'kind';
  PERFORM app_private.customer_require_owned(c,false);
  IF EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_user AND NOT is_test) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Separate real customer required'; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
  IF payment.id IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id AND decision='confirmed') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned reviewed period required'; END IF;
  IF c.operation='payment_reminder_read' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>2 OR NOT(p_command ?& ARRAY['kind','reference']) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reminder read required'; END IF;
    retained:=app_private.payment_reminder_projection(payment.id);
    PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
    RETURN jsonb_build_object('state','reminder','record',retained);
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>5 OR NOT(p_command ?& ARRAY['kind','requestId','reference','version','delivery'])
    OR jsonb_typeof(p_command->'requestId') IS DISTINCT FROM 'string' OR p_command->>'requestId' !~ '^[a-f0-9-]{36}$'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^(0|[1-9][0-9]?)$'
    OR jsonb_typeof(p_command->'delivery') IS DISTINCT FROM 'string' OR p_command->>'delivery' NOT IN('account_only','verified_email')
    OR p_command->'version'='99'::jsonb AND p_command->>'delivery'<>'account_only' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact separate reminder choice required'; END IF;
  c.request_id:=(p_command->>'requestId')::uuid; c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical request required'; END IF;
  IF p_command->>'delivery'='verified_email' AND NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Opt-in request admission exhausted'; END IF;
  IF app_private.customer_claim_request(c) THEN
    choice:=app_private.payment_reminder_selection(payment.id);
    IF choice->'version' IS DISTINCT FROM p_command->'version' OR choice->>'delivery'=p_command->>'delivery' THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Fresh distinct owned reminder choice required'; END IF;
    IF p_command->>'delivery'='verified_email' THEN
      PERFORM app_private.customer_require_owned(c,true);
      recipient:=app_private.payment_reminder_email(payment.id,clock_timestamp());
      IF recipient IS NULL OR EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts WHERE payment_id=payment.id) THEN
        RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current independent eligibility and unattempted period required'; END IF;
    END IF;
    retained:=jsonb_build_object('reference',payment.reference,'version',(p_command->>'version')::integer+1,
      'delivery',p_command->>'delivery','recipientEmail',recipient);
    UPDATE app_private.customer_requests SET payment_reminder_preference=retained WHERE user_id=p_user AND request_id=c.request_id;
    PERFORM app_private.customer_finish_request(c);
  ELSE
    SELECT payment_reminder_preference INTO retained FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id;
    IF retained IS NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained exact reminder choice required'; END IF;
  END IF;
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  RETURN jsonb_build_object('state','reminder_preference','operation','payment_reminder_preference','requestId',c.request_id,
    'reference',retained->>'reference','preference',retained-ARRAY['reference','recipientEmail']);
END;
$function$;

-- Preserve0051's granted entrypoint and receipt/submission behavior in place; no helper becomes callable.
CREATE OR REPLACE FUNCTION app_private.payment_customer_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_policy jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; payment app_private.payments; selection jsonb; retained jsonb; reply jsonb;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned payment capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  IF p_policy IS DISTINCT FROM '{}'::jsonb OR p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded native-policy command required'; END IF;
  IF p_command->>'kind' IN('payment_reminder_read','payment_reminder_preference') THEN
    RETURN app_private.payment_customer_reminder(p_user,p_session,p_email,p_expiry,p_command);
  END IF;
  IF p_command->>'kind'='payment_submit' THEN RETURN app_private.payment_submit_evidence(p_user,p_session,p_email,p_expiry,p_command); END IF;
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
  c.operation:='payment_receipt_preference'; c.request_id:=(p_command->>'requestId')::uuid; c.digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  IF p_command->>'requestId' IS DISTINCT FROM c.request_id::text THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical request required'; END IF;
  PERFORM app_private.customer_require_owned(c,p_command->>'delivery'='verified_email');
  IF EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_user AND NOT is_test) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Separate real customer required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id)
    AND (SELECT count(*) FROM app_private.customer_requests WHERE user_id=p_user)>=1000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Request bound exhausted'; END IF;
  IF app_private.customer_claim_request(c) THEN
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference' FOR UPDATE;
    selection:=app_private.payment_receipt_selection(payment.id);
    IF payment.id IS NULL OR selection->'version' IS DISTINCT FROM p_command->'version' THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact retained receipt version required'; END IF;
    retained:=jsonb_build_object('reference',payment.reference,'version',(p_command->>'version')::integer+1,'delivery',p_command->>'delivery');
    UPDATE app_private.customer_requests SET payment_receipt_preference=retained WHERE user_id=p_user AND request_id=c.request_id;
    PERFORM app_private.customer_finish_request(c);
  ELSE
    SELECT payment_receipt_preference INTO retained FROM app_private.customer_requests WHERE user_id=p_user AND request_id=c.request_id;
    IF retained IS NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained receipt choice required'; END IF;
  END IF;
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  RETURN jsonb_build_object('state','receipt_preference','operation','payment_receipt_preference','requestId',c.request_id,
    'reference',retained->>'reference','preference',retained-'reference');
END;
$function$;

-- Receipt/reminder evidence stays separate, but attempt/provider/event identities cannot collide across them.
CREATE FUNCTION app_private.billing_receipt_reminder_identity_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts a WHERE a.attempt_id=NEW.attempt_id
      OR a.provider_id IN(NEW.provider_id,NEW.evidence_provider_id) OR a.evidence_provider_id IN(NEW.provider_id,NEW.evidence_provider_id))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.delivery_events) e JOIN app_private.billing_reminder_attempts a
      ON a.delivery_events @> jsonb_build_array(jsonb_build_object('eventId',e.value->>'eventId'))) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Separate globally bound billing attempts required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER billing_receipt_reminder_identity BEFORE INSERT OR UPDATE ON app_private.billing_notice_attempts
  FOR EACH ROW EXECUTE FUNCTION app_private.billing_receipt_reminder_identity_guard();

CREATE FUNCTION app_private.guard_billing_reminder_attempt() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; preference app_private.customer_requests; reconciliation app_private.billing_reconciliations;
  observed timestamptz:=clock_timestamp(); event jsonb; occurrence timestamptz;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reminder evidence retained'; END IF;
  IF TG_OP='UPDATE' AND current_setting('role')='stratum_billing_evidence' THEN
    PERFORM app_private.require_billing_evidence();
  ELSE PERFORM app_private.require_billing_delivery(); END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=NEW.payment_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  observed:=clock_timestamp();
  IF payment.id IS NULL OR NEW.customer_id IS DISTINCT FROM payment.customer_id
    OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts a WHERE a.attempt_id=NEW.attempt_id
      OR a.provider_id IN(NEW.provider_id,NEW.evidence_provider_id) OR a.evidence_provider_id IN(NEW.provider_id,NEW.evidence_provider_id))
    OR EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts a WHERE a.payment_id<>NEW.payment_id
      AND (a.provider_id IN(NEW.provider_id,NEW.evidence_provider_id) OR a.evidence_provider_id IN(NEW.provider_id,NEW.evidence_provider_id))) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact separate reminder identity required'; END IF;
  IF TG_OP='INSERT' THEN
    SELECT * INTO reconciliation FROM app_private.billing_reconciliations WHERE payment_id=NEW.payment_id AND decision='confirmed';
    SELECT * INTO preference FROM app_private.customer_requests WHERE user_id=NEW.customer_id AND request_id=NEW.preference_request;
    IF NEW.operation IS DISTINCT FROM 'period_ended' OR NEW.state IS DISTINCT FROM 'attempted_unknown' OR NEW.dispatch_at IS NOT NULL
      OR NEW.provider_id IS NOT NULL OR NEW.accepted_at IS NOT NULL OR NEW.evidence_provider_id IS NOT NULL OR NEW.evidence_state IS NOT NULL
      OR NEW.delivery_events IS DISTINCT FROM '[]'::jsonb OR NEW.attempted_at>observed OR NEW.attempted_at<=observed-interval '10 seconds'
      OR NEW.attempted_at<reconciliation.period_ends_at OR NEW.attempted_at>=NEW.expires_at
      OR NEW.period_starts_at IS DISTINCT FROM reconciliation.period_starts_at OR NEW.period_ends_at IS DISTINCT FROM reconciliation.period_ends_at
      OR NEW.expires_at IS DISTINCT FROM reconciliation.period_ends_at+interval '604800 seconds'
      OR preference.operation IS DISTINCT FROM 'payment_reminder_preference'
      OR preference.result IS DISTINCT FROM jsonb_build_object('state','committed','operation','payment_reminder_preference')
      OR preference.payment_reminder_preference IS DISTINCT FROM jsonb_build_object('reference',payment.reference,'version',NEW.preference_version,
        'delivery','verified_email','recipientEmail',NEW.recipient_email)
      OR app_private.payment_reminder_selection(payment.id) IS DISTINCT FROM jsonb_build_object('version',NEW.preference_version,'delivery','verified_email')
      OR NEW.recipient_email IS DISTINCT FROM app_private.payment_reminder_email(payment.id,observed)
      OR (SELECT count(*) FROM app_private.billing_reminder_attempts)>=10000 THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh eligible separate reminder outbox required'; END IF;
    RETURN NEW;
  END IF;
  IF current_setting('role')='stratum_billing_evidence' THEN
    IF (to_jsonb(NEW)-ARRAY['evidence_provider_id','evidence_state','delivery_events']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['evidence_provider_id','evidence_state','delivery_events'])
      OR OLD.dispatch_at IS NULL OR NEW.evidence_provider_id IS NULL OR NEW.evidence_state IS NULL
      OR OLD.evidence_provider_id IS NOT NULL AND NEW.evidence_provider_id IS DISTINCT FROM OLD.evidence_provider_id
      OR OLD.provider_id IS NOT NULL AND NEW.evidence_provider_id IS DISTINCT FROM OLD.provider_id
      OR jsonb_typeof(NEW.delivery_events) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.delivery_events)<>jsonb_array_length(OLD.delivery_events)+1
      OR jsonb_array_length(NEW.delivery_events)>128 OR octet_length(NEW.delivery_events::text)>65536
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(OLD.delivery_events) WITH ORDINALITY e(value,position)
        WHERE NEW.delivery_events->(e.position::integer-1) IS DISTINCT FROM e.value) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Append-only exact reminder evidence required'; END IF;
    event:=NEW.delivery_events->-1;
    IF jsonb_typeof(event) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(event))<>6
      OR NOT(event ?& ARRAY['reference','attemptId','providerId','eventId','kind','occurredAt'])
      OR EXISTS(SELECT 1 FROM jsonb_each(event) e WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'string')
      OR event->>'reference' IS DISTINCT FROM payment.reference OR event->>'attemptId' IS DISTINCT FROM OLD.attempt_id::text
      OR event->>'providerId' IS DISTINCT FROM NEW.evidence_provider_id::text OR event->>'eventId' !~ '^brevo/[a-f0-9]{64}$'
      OR event->>'kind' NOT IN('provider_accepted','provider_delivered','failed','bounced','complained')
      OR NEW.evidence_state IS DISTINCT FROM app_private.billing_evidence_precedence(OLD.evidence_state,event->>'kind') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact minimal reminder event required'; END IF;
    occurrence:=(event->>'occurredAt')::timestamptz;
    IF NOT isfinite(occurrence) OR occurrence<OLD.dispatch_at-interval '5 minutes' OR occurrence>observed+interval '5 minutes'
      OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts WHERE delivery_events @> jsonb_build_array(jsonb_build_object('eventId',event->>'eventId')))
      OR EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts WHERE delivery_events @> jsonb_build_array(jsonb_build_object('eventId',event->>'eventId'))) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Reminder event conflict'; END IF;
  ELSIF NEW.dispatch_at IS DISTINCT FROM OLD.dispatch_at THEN
    IF (to_jsonb(NEW)-'dispatch_at') IS DISTINCT FROM (to_jsonb(OLD)-'dispatch_at') OR OLD.dispatch_at IS NOT NULL
      OR OLD.state<>'attempted_unknown' OR OLD.evidence_state IS NOT NULL OR NEW.dispatch_at IS NULL
      OR NEW.dispatch_at>observed OR NEW.dispatch_at<=observed-interval '10 seconds' OR NEW.dispatch_at>=OLD.expires_at
      OR app_private.payment_reminder_selection(payment.id) IS DISTINCT FROM jsonb_build_object('version',OLD.preference_version,'delivery','verified_email')
      OR OLD.recipient_email IS DISTINCT FROM app_private.payment_reminder_email(payment.id,observed) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One current eligible reminder dispatch release required'; END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['state','provider_id','accepted_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','provider_id','accepted_at'])
      OR OLD.state<>'attempted_unknown' OR NEW.state<>'provider_accepted' OR OLD.dispatch_at IS NULL OR NEW.provider_id IS NULL OR NEW.accepted_at IS NULL
      OR NEW.accepted_at>observed OR NEW.accepted_at<=observed-interval '10 seconds'
      OR NEW.evidence_provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM NEW.evidence_provider_id THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One exact reminder provider acceptance required'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER billing_reminder_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.billing_reminder_attempts
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_billing_reminder_attempt();
CREATE TRIGGER billing_reminder_no_truncate BEFORE TRUNCATE ON app_private.billing_reminder_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.billing_reminder_complete() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE retained app_private.billing_reminder_attempts; event jsonb; audit_operation text; details jsonb;
BEGIN
  SELECT * INTO retained FROM app_private.billing_reminder_attempts WHERE payment_id=NEW.payment_id;
  IF TG_OP='INSERT' THEN
    audit_operation:='billing.reminder_claim'; details:=jsonb_build_object('state','attempted_unknown','purpose','period_ended');
  ELSIF NEW.delivery_events IS DISTINCT FROM OLD.delivery_events THEN
    audit_operation:='billing.reminder_evidence'; event:=NEW.delivery_events->-1; details:=jsonb_build_object('kind',event->>'kind','purpose','period_ended');
    IF NOT retained.delivery_events @> jsonb_build_array(event)
      OR retained.evidence_provider_id IS DISTINCT FROM NEW.evidence_provider_id
      OR retained.evidence_state IS DISTINCT FROM app_private.billing_evidence_precedence(retained.evidence_state,event->>'kind') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Final exact reminder event required'; END IF;
  ELSIF NEW.dispatch_at IS DISTINCT FROM OLD.dispatch_at THEN
    audit_operation:='billing.reminder_dispatch'; details:=jsonb_build_object('state','attempted_unknown','purpose','period_ended');
  ELSE audit_operation:='billing.reminder_accept'; details:=jsonb_build_object('state','provider_accepted','purpose','period_ended'); END IF;
  IF (to_jsonb(retained)-ARRAY['state','provider_id','accepted_at','evidence_provider_id','evidence_state','delivery_events']) IS DISTINCT FROM
      (to_jsonb(NEW)-ARRAY['state','provider_id','accepted_at','evidence_provider_id','evidence_state','delivery_events'])
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id IS NULL AND target_id=NEW.payment_id AND operation=audit_operation
      AND outcome='committed' AND safe_details=details AND recorded_at>=transaction_timestamp() AND recorded_at<=clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained reminder operation and exact sanitized audit required'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER billing_reminder_committed AFTER INSERT OR UPDATE ON app_private.billing_reminder_attempts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.billing_reminder_complete();

-- Fixed sentinel selects at most one native eligible period; it is never a caller-selected customer/amount.
-- The second exact reference/attempt call consumes dispatch_at once, rechecking consent and eligibility after claim COMMIT.
-- Neither call can be repeated to resend. Original receipt behavior remains in a nongranted helper.
ALTER FUNCTION app_private.billing_notice_claim(text,uuid) RENAME TO billing_notice_claim_receipt;
CREATE FUNCTION app_private.billing_notice_claim(p_reference text,p_attempt uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; reconciliation app_private.billing_reconciliations; attempt app_private.billing_reminder_attempts;
  preference app_private.customer_requests; observed timestamptz:=clock_timestamp(); work integer;
BEGIN
  PERFORM app_private.require_billing_delivery();
  IF p_reference IS NULL OR p_attempt IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed notice selection required'; END IF;
  IF p_reference='monthly-reminders' THEN
    IF EXISTS(SELECT 1 FROM app_private.billing_notice_attempts WHERE attempt_id=p_attempt)
      OR EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts WHERE attempt_id=p_attempt) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Fresh global attempt required'; END IF;
    SELECT count(*) INTO work FROM (SELECT payment_id FROM app_private.billing_reconciliations WHERE decision='confirmed'
      AND period_ends_at<=observed AND period_ends_at>observed-interval '604800 seconds' LIMIT 10001) candidates;
    IF work>10000 OR (SELECT count(*) FROM app_private.billing_reminder_attempts)>=10000 THEN
      RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Reminder work or retained evidence capacity exhausted'; END IF;
    SELECT p.* INTO payment FROM app_private.payments p JOIN app_private.billing_reconciliations r ON r.payment_id=p.id
      JOIN LATERAL (SELECT choice.payment_reminder_preference AS value FROM app_private.customer_requests choice
        WHERE choice.user_id=p.customer_id AND choice.operation='payment_reminder_preference'
          AND choice.payment_reminder_preference->>'reference'=p.reference
          AND choice.result=jsonb_build_object('state','committed','operation','payment_reminder_preference')
        ORDER BY (choice.payment_reminder_preference->>'version')::integer DESC LIMIT 1) opted ON true
      WHERE r.decision='confirmed' AND r.period_ends_at<=observed AND r.period_ends_at>observed-interval '604800 seconds'
        AND NOT EXISTS(SELECT 1 FROM app_private.billing_reminder_attempts a WHERE a.payment_id=p.id
          OR a.customer_id=p.customer_id AND a.period_starts_at=r.period_starts_at AND a.period_ends_at=r.period_ends_at AND a.operation='period_ended')
        AND opted.value->>'delivery'='verified_email'
        -- A changed native email must not starve later candidates or redirect a historical choice.
        AND opted.value->>'recipientEmail'=app_private.payment_reminder_email(p.id,observed)
      ORDER BY r.period_ends_at,p.id LIMIT 1;
    IF payment.id IS NULL THEN RETURN jsonb_build_object('state','skipped'); END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
    SELECT * INTO payment FROM app_private.payments WHERE id=payment.id FOR UPDATE;
    SELECT * INTO reconciliation FROM app_private.billing_reconciliations WHERE payment_id=payment.id AND decision='confirmed' FOR SHARE;
    SELECT * INTO preference FROM app_private.customer_requests WHERE user_id=payment.customer_id
      AND payment_reminder_preference->>'reference'=payment.reference AND operation='payment_reminder_preference'
      AND result=jsonb_build_object('state','committed','operation','payment_reminder_preference')
      ORDER BY (payment_reminder_preference->>'version')::integer DESC LIMIT 1 FOR SHARE;
    observed:=clock_timestamp();
    INSERT INTO app_private.billing_reminder_attempts(payment_id,customer_id,preference_request,preference_version,recipient_email,
      period_starts_at,period_ends_at,expires_at,attempt_id,attempted_at)
      VALUES(payment.id,payment.customer_id,preference.request_id,(preference.payment_reminder_preference->>'version')::integer,
        preference.payment_reminder_preference->>'recipientEmail',reconciliation.period_starts_at,reconciliation.period_ends_at,
        reconciliation.period_ends_at+interval '604800 seconds',p_attempt,observed) RETURNING * INTO attempt;
    INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details)
      VALUES('billing.reminder_claim',payment.id,'committed',jsonb_build_object('state','attempted_unknown','purpose','period_ended'));
    RETURN jsonb_build_object('state','reminder_claimed','reference',payment.reference,'attemptId',attempt.attempt_id,
      'periodStartsAt',attempt.period_starts_at,'periodEndsAt',attempt.period_ends_at,'expiresAt',attempt.expires_at);
  END IF;
  IF p_reference !~ '^pay_[a-f0-9]{48}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact notice reference required'; END IF;
  SELECT * INTO attempt FROM app_private.billing_reminder_attempts WHERE attempt_id=p_attempt;
  IF attempt.payment_id IS NULL THEN RETURN app_private.billing_notice_claim_receipt(p_reference,p_attempt); END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=attempt.payment_id AND reference=p_reference;
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained reminder required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO attempt FROM app_private.billing_reminder_attempts WHERE payment_id=payment.id FOR UPDATE;
  observed:=clock_timestamp();
  UPDATE app_private.billing_reminder_attempts SET dispatch_at=observed WHERE payment_id=payment.id RETURNING * INTO attempt;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details)
    VALUES('billing.reminder_dispatch',payment.id,'committed',jsonb_build_object('state','attempted_unknown','purpose','period_ended'));
  RETURN jsonb_build_object('state','reminder_ready','reference',payment.reference,'attemptId',attempt.attempt_id,'email',attempt.recipient_email,
    'periodStartsAt',attempt.period_starts_at,'periodEndsAt',attempt.period_ends_at,'expiresAt',attempt.expires_at,'timezone',payment.policy_snapshot->>'timezone');
END;
$function$;

ALTER FUNCTION app_private.billing_notice_accept(text,uuid,uuid) RENAME TO billing_notice_accept_receipt;
CREATE FUNCTION app_private.billing_notice_accept(p_reference text,p_attempt uuid,p_provider uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.billing_reminder_attempts;
BEGIN
  PERFORM app_private.require_billing_delivery();
  IF p_reference IS NULL OR p_reference !~ '^pay_[a-f0-9]{48}$' OR p_attempt IS NULL OR p_provider IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact billing acceptance required'; END IF;
  SELECT * INTO attempt FROM app_private.billing_reminder_attempts WHERE attempt_id=p_attempt;
  IF attempt.payment_id IS NULL THEN RETURN app_private.billing_notice_accept_receipt(p_reference,p_attempt,p_provider); END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=attempt.payment_id AND reference=p_reference;
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained reminder required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO attempt FROM app_private.billing_reminder_attempts WHERE payment_id=payment.id FOR UPDATE;
  UPDATE app_private.billing_reminder_attempts SET state='provider_accepted',provider_id=p_provider,accepted_at=clock_timestamp() WHERE payment_id=payment.id;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details)
    VALUES('billing.reminder_accept',payment.id,'committed',jsonb_build_object('state','provider_accepted','purpose','period_ended'));
  RETURN jsonb_build_object('state','evidence_recorded','reference',p_reference,'attemptId',p_attempt,'delivery','provider_accepted');
END;
$function$;

-- Minimal existing six-field callback routes only by its globally unique native retained attempt.
-- Reminder MAC authentication occurs before this evidence-only callable; no purpose/recipient/send input is accepted.
ALTER FUNCTION app_private.billing_notice_evidence(jsonb) RENAME TO billing_notice_evidence_receipt;
CREATE FUNCTION app_private.billing_notice_evidence(p_evidence jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.billing_reminder_attempts; occurrence timestamptz; event jsonb; duplicate jsonb;
BEGIN
  PERFORM app_private.require_billing_evidence();
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object' OR octet_length(p_evidence::text)>2048
    OR (SELECT count(*) FROM jsonb_object_keys(p_evidence))<>6 OR NOT(p_evidence ?& ARRAY['reference','attemptId','providerId','eventId','kind','occurredAt'])
    OR EXISTS(SELECT 1 FROM jsonb_each(p_evidence) e WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'string')
    OR p_evidence->>'reference' !~ '^pay_[a-f0-9]{48}$' OR p_evidence->>'eventId' !~ '^brevo/[a-f0-9]{64}$'
    OR p_evidence->>'kind' NOT IN('provider_accepted','provider_delivered','failed','bounced','complained')
    OR p_evidence->>'attemptId' IS DISTINCT FROM ((p_evidence->>'attemptId')::uuid)::text
    OR p_evidence->>'providerId' IS DISTINCT FROM ((p_evidence->>'providerId')::uuid)::text THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact minimal billing evidence required'; END IF;
  SELECT * INTO attempt FROM app_private.billing_reminder_attempts WHERE attempt_id=(p_evidence->>'attemptId')::uuid;
  IF attempt.payment_id IS NULL THEN RETURN app_private.billing_notice_evidence_receipt(p_evidence); END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=attempt.payment_id AND reference=p_evidence->>'reference';
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact original reminder attempt required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO attempt FROM app_private.billing_reminder_attempts WHERE payment_id=payment.id FOR UPDATE;
  occurrence:=(p_evidence->>'occurredAt')::timestamptz;
  IF attempt.dispatch_at IS NULL OR NOT isfinite(occurrence) OR occurrence<attempt.dispatch_at-interval '5 minutes' OR occurrence>clock_timestamp()+interval '5 minutes'
    OR attempt.provider_id IS NOT NULL AND attempt.provider_id IS DISTINCT FROM (p_evidence->>'providerId')::uuid
    OR attempt.evidence_provider_id IS NOT NULL AND attempt.evidence_provider_id IS DISTINCT FROM (p_evidence->>'providerId')::uuid
    OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts WHERE delivery_events @> jsonb_build_array(jsonb_build_object('eventId',p_evidence->>'eventId'))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained reminder dispatch evidence required'; END IF;
  event:=p_evidence||jsonb_build_object('attemptId',attempt.attempt_id,'providerId',(p_evidence->>'providerId')::uuid,'occurredAt',occurrence);
  SELECT e.value INTO duplicate FROM app_private.billing_reminder_attempts a CROSS JOIN LATERAL jsonb_array_elements(a.delivery_events) e
    WHERE a.delivery_events @> jsonb_build_array(jsonb_build_object('eventId',p_evidence->>'eventId')) AND e.value->>'eventId'=p_evidence->>'eventId';
  IF duplicate IS NOT NULL THEN
    IF NOT attempt.delivery_events @> jsonb_build_array(event) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Reminder event conflict'; END IF;
    RETURN jsonb_build_object('state','evidence_recorded','reference',payment.reference,'attemptId',attempt.attempt_id,'delivery',attempt.evidence_state);
  END IF;
  IF jsonb_array_length(attempt.delivery_events)>=128 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Reminder evidence capacity reached'; END IF;
  UPDATE app_private.billing_reminder_attempts SET evidence_provider_id=(event->>'providerId')::uuid,
    evidence_state=app_private.billing_evidence_precedence(evidence_state,event->>'kind'),delivery_events=delivery_events||jsonb_build_array(event) WHERE payment_id=payment.id;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details)
    VALUES('billing.reminder_evidence',payment.id,'committed',jsonb_build_object('kind',event->>'kind','purpose','period_ended'));
  RETURN jsonb_build_object('state','evidence_recorded','reference',payment.reference,'attemptId',attempt.attempt_id,
    'delivery',app_private.billing_evidence_precedence(attempt.evidence_state,event->>'kind'));
END;
$function$;

REVOKE ALL ON FUNCTION app_private.payment_reminder_selection(uuid),app_private.payment_reminder_email(uuid,timestamptz),
  app_private.payment_reminder_projection(uuid),app_private.payment_reminder_request_guard(),app_private.payment_reminder_request_complete(),
  app_private.payment_customer_reminder(uuid,uuid,text,timestamptz,jsonb),app_private.billing_receipt_reminder_identity_guard(),
  app_private.guard_billing_reminder_attempt(),app_private.billing_reminder_complete(),
  app_private.billing_notice_claim_receipt(text,uuid),app_private.billing_notice_accept_receipt(text,uuid,uuid),app_private.billing_notice_evidence_receipt(jsonb),
  app_private.billing_notice_claim(text,uuid),app_private.billing_notice_accept(text,uuid,uuid),app_private.billing_notice_evidence(jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer,stratum_billing,stratum_billing_delivery,stratum_billing_evidence;
-- These are the exact existing sender/evidence inventories, not additional runtime callables.
GRANT EXECUTE ON FUNCTION app_private.billing_notice_claim(text,uuid),app_private.billing_notice_accept(text,uuid,uuid) TO stratum_billing_delivery;
GRANT EXECUTE ON FUNCTION app_private.billing_notice_evidence(jsonb) TO stratum_billing_evidence;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
