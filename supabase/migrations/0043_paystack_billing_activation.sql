-- Evidence-bound Paystack period activation after0042/grants0067. NOT RUN, 2026-11-11.
-- Reuses billing_reconciliations, its period/notice/audit/MFA guards and the existing exact two billing entrypoints.
-- No provider calls/credentials, automatic activation, duplicate subscriptions, new runtime grant or late-transfer exception.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('billing.activate_paystack','security','directory','cofounder',true);
ALTER FUNCTION app_private.validate_billing_comparison(app_private.payments,uuid,jsonb,text) RENAME TO validate_till_billing_comparison;
CREATE FUNCTION app_private.validate_billing_comparison(p_payment app_private.payments,p_actor uuid,p_command jsonb,p_rule text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE attempt app_private.paystack_attempts; policy app_private.customer_policies; field text;
  observed timestamptz:=clock_timestamp(); paid timestamptz; starts timestamptz; ends timestamptz; zone text;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed reconciliation object required'; END IF;
  IF p_command->>'kind' IS DISTINCT FROM 'activate_paystack' THEN
    IF EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=p_payment.id) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Provider selection excludes manual reconciliation'; END IF;
    PERFORM app_private.validate_till_billing_comparison(p_payment,p_actor,p_command,p_rule);
    RETURN;
  END IF;
  IF octet_length(p_command::text)>4096 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>12
    OR NOT(p_command ?& ARRAY['kind','reference','version','reviewReference','conflictReviewReference','evidenceDigest','amountMinor','currency','paidAt','periodStartsAt','periodEndsAt','periodReviewReference']) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact provider activation fields required'; END IF;
  IF p_payment.id IS NULL OR p_payment.status<>'pending' OR p_payment.version<>1
    OR p_command->'version' IS DISTINCT FROM '1'::jsonb OR p_command->>'reference' IS DISTINCT FROM p_payment.reference
    OR p_rule IS DISTINCT FROM 'reviewed_explicit_calendar_month' OR p_rule IS DISTINCT FROM p_payment.policy_snapshot->>'periodRule' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact pending provider agreement and period rule required'; END IF;
  SELECT * INTO attempt FROM app_private.paystack_attempts WHERE payment_id=p_payment.id;
  IF attempt.payment_id IS NULL OR attempt.customer_id IS DISTINCT FROM p_payment.customer_id OR attempt.domain<>'live' OR attempt.success IS NULL
    OR NOT EXISTS(SELECT 1 FROM app_private.paystack_events WHERE payment_id=p_payment.id AND verified_at>=attempt.verified_at)
    OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE payment_id=p_payment.id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independently verified live provider evidence required'; END IF;
  PERFORM app_private.validate_paystack_success(p_payment.id,attempt.success);
  IF attempt.transaction_id IS DISTINCT FROM (attempt.success->>'transactionId')::numeric
    OR p_command->>'evidenceDigest' IS DISTINCT FROM encode(sha256(convert_to(attempt.success::text,'UTF8')),'hex')
    OR p_command->'amountMinor' IS DISTINCT FROM attempt.success->'amountMinor' OR p_command->>'currency' IS DISTINCT FROM 'KES'
    OR p_command->>'paidAt' IS DISTINCT FROM attempt.success->>'paidAt' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact retained provider evidence digest and facts required'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_each(p_command) item WHERE item.key NOT IN('amountMinor','version') AND jsonb_typeof(item.value) IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Typed provider review fields required'; END IF;
  FOREACH field IN ARRAY ARRAY['reviewReference','conflictReviewReference','periodReviewReference'] LOOP
    IF length(p_command->>field) NOT BETWEEN 1 AND 200 OR p_command->>field<>btrim(p_command->>field) OR p_command->>field ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Genuine independent activation reviews required'; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT value) FROM unnest(ARRAY[p_command->>'reviewReference',p_command->>'conflictReviewReference',p_command->>'periodReviewReference']) value)<>3 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Distinct evidence conflict and period reviews required'; END IF;
  IF p_actor IS NULL OR p_actor=p_payment.customer_id OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_payment.customer_id)
    OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_payment.customer_id AND NOT is_test)
    OR EXISTS(SELECT 1 FROM app_private.customers c JOIN app_private.profiles a ON a.id=p_actor JOIN app_auth_bridge.users u ON u.id=p_actor
      WHERE c.id=p_payment.customer_id AND (lower(btrim(c.email))=lower(btrim(a.email)) OR lower(btrim(c.email))=lower(btrim(u.email)))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independent real-customer activation required'; END IF;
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
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit finite activation instants required'; END IF;
  END LOOP;
  paid:=(p_command->>'paidAt')::timestamptz; starts:=(p_command->>'periodStartsAt')::timestamptz; ends:=(p_command->>'periodEndsAt')::timestamptz;
  zone:=p_payment.policy_snapshot->>'timezone';
  IF NOT isfinite(paid) OR NOT isfinite(starts) OR NOT isfinite(ends) OR paid<p_payment.created_at OR paid>p_payment.due_at OR paid>observed
    OR starts<paid OR starts>observed+interval '366 days' OR ends<=starts
    OR ends IS DISTINCT FROM (((starts AT TIME ZONE zone)+interval '1 month') AT TIME ZONE zone)
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations r WHERE r.customer_id=p_payment.customer_id AND r.decision='confirmed'
      AND r.payment_id<>p_payment.id AND r.period_starts_at<ends AND r.period_ends_at>starts) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Timely nonoverlapping reviewed calendar month required'; END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.guard_billing_final(p_row app_private.billing_reconciliations) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions; observed timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=p_row.payment_id;
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=p_row.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,p_row.actor_id,proof.auth_session_id,true);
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
    OR p_row.notice_state IS DISTINCT FROM (CASE payment.policy_snapshot->>'receiptDelivery' WHEN 'verified_email' THEN 'queued' ELSE 'account_only' END)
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
CREATE OR REPLACE FUNCTION app_private.billing_record_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('record',app_private.payment_owned_projection(p.id),'code',c.code,'decision',r.decision,'notice',coalesce(n.state,r.notice_state),
    'provider',CASE WHEN a.success IS NULL THEN NULL ELSE jsonb_build_object('state','verified_transfer',
      'evidenceDigest',encode(sha256(convert_to(a.success::text,'UTF8')),'hex'),'amountMinor',a.success->'amountMinor','currency','KES',
      'paidAt',a.success->>'paidAt','verifiedAt',a.verified_at,'domain',a.domain) END)
  FROM app_private.payments p LEFT JOIN app_private.payment_code_reservations c ON c.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id LEFT JOIN app_private.billing_notice_attempts n ON n.payment_id=p.id
  LEFT JOIN app_private.paystack_attempts a ON a.payment_id=p.id WHERE p.id=p_id;
$function$;
REVOKE ALL ON FUNCTION app_private.validate_till_billing_comparison(app_private.payments,uuid,jsonb,text),
  app_private.validate_billing_comparison(app_private.payments,uuid,jsonb,text),app_private.billing_record_projection(uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,stratum_paystack_checkout,stratum_paystack_webhook;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
