-- Reviewed late-transfer activation after0049; NOT RUN, 2026-11-12.
-- Existing agreements/history/reservations/provider success stay immutable. No new role, table, grant or provider call.
-- Only still-open reserved Till evidence or independently verified live Paystack success can activate one reviewed month.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  SELECT 'billing.'||kind,'security','directory','cofounder',true FROM unnest(ARRAY['confirm_late','activate_paystack_late']) kind;

-- Optional explicit window belongs to the original snapshot, never a later policy or inferred historical permission.
CREATE OR REPLACE FUNCTION app_private.validate_payment_policy(p_policy jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE field text; handling jsonb;
BEGIN
  IF p_policy IS NULL OR jsonb_typeof(p_policy) IS DISTINCT FROM 'object' OR octet_length(p_policy::text)>16000
    OR (SELECT count(*) FROM jsonb_object_keys(p_policy))<>(CASE WHEN p_policy ? 'lateTransferHandling' THEN 13 ELSE 12 END)
    OR NOT(p_policy ?& ARRAY['version','timezone','dueMinutes','tillNumber','instructions','periodPolicy','refundPolicy','lateTransferPolicy','noticePreferencePolicy','reviewReference','periodRule','receiptDelivery'])
    OR p_policy->>'periodRule' IS DISTINCT FROM 'reviewed_explicit_calendar_month'
    OR jsonb_typeof(p_policy->'receiptDelivery') IS DISTINCT FROM 'string' OR p_policy->>'receiptDelivery' NOT IN('account_only','verified_email')
    OR jsonb_typeof(p_policy->'dueMinutes') IS DISTINCT FROM 'number' OR p_policy->>'dueMinutes' !~ '^[1-9][0-9]{0,4}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed payment policy required'; END IF;
  IF (p_policy->>'dueMinutes')::integer NOT BETWEEN 5 AND 43200 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid due policy'; END IF;
  FOREACH field IN ARRAY ARRAY['version','timezone','tillNumber','instructions','periodPolicy','refundPolicy','lateTransferPolicy','noticePreferencePolicy','reviewReference'] LOOP
    IF jsonb_typeof(p_policy->field) IS DISTINCT FROM 'string' OR p_policy->>field IS DISTINCT FROM btrim(p_policy->>field)
      OR length(p_policy->>field) NOT BETWEEN 1 AND (CASE field WHEN 'version' THEN 80 WHEN 'timezone' THEN 80 WHEN 'tillNumber' THEN 10 WHEN 'reviewReference' THEN 200 WHEN 'noticePreferencePolicy' THEN 1000 ELSE 2000 END)
      OR p_policy->>field ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid payment policy text'; END IF;
  END LOOP;
  IF p_policy->>'tillNumber' !~ '^[0-9]{5,10}$' OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=p_policy->>'timezone') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit Till and timezone required'; END IF;
  IF p_policy ? 'lateTransferHandling' THEN
    handling:=p_policy->'lateTransferHandling';
    IF jsonb_typeof(handling) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit late window object required'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(handling))<>2 OR NOT(handling ?& ARRAY['rule','maximumMinutes'])
      OR handling->>'rule' IS DISTINCT FROM 'reviewed_calendar_month'
      OR jsonb_typeof(handling->'maximumMinutes') IS DISTINCT FROM 'number' OR handling->>'maximumMinutes' !~ '^[1-9][0-9]{0,4}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact late window required'; END IF;
    IF (handling->>'maximumMinutes')::integer NOT BETWEEN 1 AND 43200 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded reviewed late minutes required'; END IF;
  END IF;
END;
$function$;

-- Fixed finite mapping is shared by insertion and deferred final proof; unknown kinds never default to rejection.
CREATE FUNCTION app_private.billing_command_decision(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE p_kind WHEN 'confirm' THEN 'confirmed' WHEN 'confirm_late' THEN 'confirmed'
    WHEN 'activate_paystack' THEN 'confirmed' WHEN 'activate_paystack_late' THEN 'confirmed' WHEN 'reject' THEN 'rejected' END;
$function$;

-- Complete comparison stays on actual immutable rows; no synthetic due date or translated MFA command.
CREATE OR REPLACE FUNCTION app_private.validate_billing_comparison(p_payment app_private.payments,p_actor uuid,p_command jsonb,p_rule text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE kind text; expected text[]; field text; reviews text[]; attempt app_private.paystack_attempts; policy app_private.customer_policies;
  paid timestamptz; starts timestamptz; ends timestamptz; zone text; observed timestamptz:=clock_timestamp(); late boolean; provider boolean;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>4096 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed bounded billing object required'; END IF;
  kind:=p_command->>'kind'; provider:=kind IN('activate_paystack','activate_paystack_late'); late:=kind IN('confirm_late','activate_paystack_late');
  expected:=CASE kind
    WHEN 'confirm' THEN ARRAY['kind','reference','version','reviewReference','conflictReviewReference','code','amountMinor','currency','tillNumber','paidAt','periodStartsAt','periodEndsAt','periodReviewReference']
    WHEN 'confirm_late' THEN ARRAY['kind','reference','version','reviewReference','conflictReviewReference','code','amountMinor','currency','tillNumber','paidAt','periodStartsAt','periodEndsAt','periodReviewReference','lateReviewReference']
    WHEN 'activate_paystack' THEN ARRAY['kind','reference','version','reviewReference','conflictReviewReference','evidenceDigest','amountMinor','currency','paidAt','periodStartsAt','periodEndsAt','periodReviewReference']
    WHEN 'activate_paystack_late' THEN ARRAY['kind','reference','version','reviewReference','conflictReviewReference','evidenceDigest','amountMinor','currency','paidAt','periodStartsAt','periodEndsAt','periodReviewReference','lateReviewReference']
    WHEN 'reject' THEN ARRAY['kind','reference','version','reviewReference','conflictReviewReference','reason'] END;
  IF expected IS NULL OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>cardinality(expected) OR NOT(p_command ?& expected)
    OR EXISTS(SELECT 1 FROM jsonb_each(p_command) item WHERE jsonb_typeof(item.value) IS DISTINCT FROM CASE WHEN item.key IN('amountMinor','version') THEN 'number' ELSE 'string' END) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact typed reconciliation fields required'; END IF;
  IF p_payment.id IS NULL OR p_payment.closed_as IS NOT NULL OR p_command->>'reference' IS DISTINCT FROM p_payment.reference
    OR p_rule IS DISTINCT FROM 'reviewed_explicit_calendar_month' OR p_rule IS DISTINCT FROM p_payment.policy_snapshot->>'periodRule'
    OR p_payment.status IS DISTINCT FROM (CASE WHEN provider THEN 'pending' ELSE 'submitted' END)
    OR p_payment.version IS DISTINCT FROM (CASE WHEN provider THEN 1 ELSE 2 END)
    OR p_command->'version' IS DISTINCT FROM to_jsonb(p_payment.version) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact open retained obligation required'; END IF;
  reviews:=ARRAY['reviewReference','conflictReviewReference'];
  IF kind<>'reject' THEN reviews:=reviews||ARRAY['periodReviewReference']; END IF;
  IF late THEN reviews:=reviews||ARRAY['lateReviewReference']; END IF;
  FOREACH field IN ARRAY reviews LOOP
    IF length(p_command->>field) NOT BETWEEN 1 AND 200 OR p_command->>field<>btrim(p_command->>field) OR p_command->>field ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Genuine independent billing reviews required'; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT p_command->>key) FROM unnest(reviews) key)<>cardinality(reviews) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Distinct evidence conflict period and late reviews required'; END IF;
  IF p_actor IS NULL OR p_actor=p_payment.customer_id OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_payment.customer_id)
    OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_payment.customer_id AND NOT is_test)
    OR EXISTS(SELECT 1 FROM app_private.customers c JOIN app_private.profiles a ON a.id=p_actor JOIN app_auth_bridge.users u ON u.id=p_actor
      WHERE c.id=p_payment.customer_id AND (lower(btrim(c.email))=lower(btrim(a.email)) OR lower(btrim(c.email))=lower(btrim(u.email)))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independent real-customer reconciliation required'; END IF;
  IF provider THEN
    SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=p_payment.id;
    IF attempt.payment_id IS NULL OR attempt.customer_id IS DISTINCT FROM p_payment.customer_id OR attempt.domain<>'live' OR attempt.success IS NULL
      OR NOT EXISTS(SELECT 1 FROM app_private.paystack_events WHERE payment_id=p_payment.id AND verified_at>=attempt.verified_at)
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=p_payment.id) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independently verified live provider evidence required'; END IF;
    PERFORM app_private.validate_paystack_success(p_payment.id,attempt.success);
    IF attempt.transaction_id IS DISTINCT FROM (attempt.success->>'transactionId')::numeric
      OR p_command->>'evidenceDigest' IS DISTINCT FROM encode(sha256(convert_to(attempt.success::text,'UTF8')),'hex')
      OR p_command->'amountMinor' IS DISTINCT FROM attempt.success->'amountMinor' OR p_command->>'paidAt' IS DISTINCT FROM attempt.success->>'paidAt' THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact retained provider digest and facts required'; END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=p_payment.id)
      OR NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=p_payment.id AND customer_id=p_payment.customer_id) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reserved manual evidence without provider selection required'; END IF;
    IF kind='reject' THEN
      IF p_command->>'reason' NOT IN('record_not_found','details_mismatch','duplicate_transfer','outside_due_policy') THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed rejection reason required'; END IF;
      RETURN;
    END IF;
    IF NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=p_payment.id AND customer_id=p_payment.customer_id AND code=p_command->>'code')
      OR p_command->>'tillNumber' IS DISTINCT FROM p_payment.policy_snapshot->>'tillNumber' THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact actual reserved Till facts required'; END IF;
  END IF;
  IF p_command->'amountMinor' IS DISTINCT FROM p_payment.price_snapshot->'amountMinor' OR p_command->>'currency' IS DISTINCT FROM 'KES' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact agreed amount and currency required'; END IF;
  policy:=app_private.customer_current_policy();
  IF policy.version IS NULL OR NOT app_private.customer_terms_current(p_payment.customer_id,policy)
    OR NOT EXISTS(SELECT 1 FROM app_private.customer_eligibility e WHERE e.user_id=p_payment.customer_id AND e.policy_version=policy.version
      AND e.basis=policy.eligibility_mode AND e.revoked_at IS NULL AND e.verified_at<=observed AND e.expires_at>observed)
    OR NOT EXISTS(SELECT 1 FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
      WHERE a.user_id=p_payment.customer_id AND a.acceptance_kind='terms' AND d.audience='customer' AND d.kind='terms'
        AND d.version=p_payment.price_snapshot->>'termsVersion' AND a.accepted_at<=p_payment.created_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained agreement and current eligibility terms required'; END IF;
  FOREACH field IN ARRAY ARRAY['paidAt','periodStartsAt','periodEndsAt'] LOOP
    IF length(p_command->>field)>64 OR p_command->>field !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit finite billing instants required'; END IF;
  END LOOP;
  paid:=(p_command->>'paidAt')::timestamptz; starts:=(p_command->>'periodStartsAt')::timestamptz; ends:=(p_command->>'periodEndsAt')::timestamptz;
  zone:=p_payment.policy_snapshot->>'timezone';
  IF NOT isfinite(paid) OR NOT isfinite(starts) OR NOT isfinite(ends) OR paid<p_payment.created_at OR paid>observed
    OR starts<paid OR starts>observed+interval '366 days' OR ends<=starts
    OR ends IS DISTINCT FROM (((starts AT TIME ZONE zone)+interval '1 month') AT TIME ZONE zone)
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations r WHERE r.customer_id=p_payment.customer_id AND r.decision='confirmed'
      AND r.payment_id<>p_payment.id AND r.period_starts_at<ends AND r.period_ends_at>starts) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Eligible nonoverlapping reviewed calendar month required'; END IF;
  IF late THEN
    PERFORM app_private.validate_payment_policy(p_payment.policy_snapshot);
    IF p_payment.policy_snapshot->'lateTransferHandling'->>'rule' IS DISTINCT FROM 'reviewed_calendar_month'
      OR paid<=p_payment.due_at
      OR paid>p_payment.due_at+((p_payment.policy_snapshot->'lateTransferHandling'->>'maximumMinutes')::integer*interval '1 minute') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Original explicit late window and actually late transfer required'; END IF;
  ELSIF paid>p_payment.due_at THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Timely transfer required by this command';
  END IF;
END;
$function$;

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
  delivery:=app_private.payment_receipt_selection(payment.id)->>'delivery'; observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own billing verification required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,billing_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'billing.'||(p_command->>'kind'),payment.reference,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.billing_reconciliations(payment_id,customer_id,decision,actor_id,challenge_id,command,recorded_at,period_starts_at,period_ends_at,period_rule,notice_state,recipient_email)
    VALUES(payment.id,payment.customer_id,app_private.billing_command_decision(p_command->>'kind'),p_actor,p_challenge,p_command,observed,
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
    OR app_private.billing_command_decision(NEW.command->>'kind') IS NULL OR NEW.decision IS DISTINCT FROM app_private.billing_command_decision(NEW.command->>'kind')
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
    OR app_private.billing_command_decision(p_row.command->>'kind') IS NULL OR p_row.decision IS DISTINCT FROM app_private.billing_command_decision(p_row.command->>'kind')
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

-- Keep the same runtime function identity and grants; policy operations retain their independent cofounder proof.
CREATE OR REPLACE FUNCTION app_private.billing_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; previous app_private.billing_policy_versions; kind text; fields jsonb; verified timestamptz; observed timestamptz;
BEGIN
  own_session:=app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed billing object required'; END IF;
  kind:=p_command->>'kind';
  IF app_private.billing_command_decision(kind) IS NOT NULL THEN
    RETURN app_private.billing_reconciliation_change(p_handle,p_actor,p_session,p_command,p_challenge,p_factor,p_rule); END IF;
  IF kind IS NULL OR kind NOT IN('policy_save','policy_approve','policy_publish','policy_withdraw') OR octet_length(p_command::text)>20000
    OR p_rule IS DISTINCT FROM 'reviewed_explicit_calendar_month' OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE WHEN kind='policy_save' THEN 3 ELSE 2 END)
    OR NOT(p_command ?& ARRAY['kind','version']) OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR p_command->>'version' !~ '^(0|[1-9][0-9]{0,9})$' OR (p_command->>'version')::bigint NOT BETWEEN 0 AND 2147483644
    OR kind='policy_save' AND NOT(p_command ? 'fields')
    OR NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND membership_kind='cofounder' AND is_active) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed cofounder policy command required'; END IF;
  SELECT * INTO previous FROM app_private.billing_policy_versions ORDER BY version DESC LIMIT 1;
  IF coalesce(previous.version,0)<>(p_command->>'version')::integer OR (SELECT count(*) FROM app_private.billing_policy_versions)>=1000 THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Policy version or history bound conflict'; END IF;
  fields:=CASE WHEN kind='policy_save' THEN p_command->'fields' ELSE previous.fields END;
  PERFORM app_private.validate_billing_settings(fields); observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own policy TOTP required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,billing_settings_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'billing.'||kind,'billing_policy',verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.billing_policy_versions(version,operation,fields,actor_id,challenge_id,recorded_at)
    VALUES(coalesce(previous.version,0)+1,kind,fields,p_actor,p_challenge,observed);
  INSERT INTO app_private.audit_events(actor_id,operation,outcome,safe_details)
    VALUES(p_actor,'billing.'||kind,'committed',jsonb_build_object('version',coalesce(previous.version,0)+1));
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  RETURN jsonb_build_object('state','committed','operation',kind,'record',app_private.billing_settings_projection());
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.billing_record_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('record',app_private.payment_owned_projection(p.id),'code',c.code,'decision',r.decision,
    'notice',coalesce(n.evidence_state,n.state,r.notice_state),'lateTransferHandling',p.policy_snapshot->'lateTransferHandling',
    'provider',CASE WHEN a.success IS NULL THEN NULL ELSE jsonb_build_object('state','verified_transfer',
      'evidenceDigest',encode(sha256(convert_to(a.success::text,'UTF8')),'hex'),'amountMinor',a.success->'amountMinor','currency','KES',
      'paidAt',a.success->>'paidAt','verifiedAt',a.verified_at,'domain',a.domain) END)
  FROM app_private.payments p LEFT JOIN app_private.payment_code_reservations c ON c.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id LEFT JOIN app_private.billing_notice_attempts n ON n.payment_id=p.id
  LEFT JOIN app_private.paystack_attempts a ON a.payment_id=p.id WHERE p.id=p_id;
$function$;
REVOKE ALL ON FUNCTION app_private.validate_payment_policy(jsonb),app_private.billing_command_decision(text),
  app_private.validate_billing_comparison(app_private.payments,uuid,jsonb,text),
  app_private.billing_reconciliation_change(text,uuid,uuid,jsonb,uuid,uuid,text),app_private.guard_billing_reconciliation(),
  app_private.guard_billing_final(app_private.billing_reconciliations),app_private.billing_record_projection(uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,stratum_paystack_checkout,stratum_paystack_webhook,stratum_billing_delivery,stratum_billing_evidence;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
