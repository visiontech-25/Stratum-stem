-- Manual Till reconciliation after0039/grants0061 and role0062, followed by0063. NOT RUN, 2026-11-11.
-- One necessary evidence store also owns its reviewed period and fixed durable billing notice.
-- Existing agreements/reservations are never rewritten. No mail dispatch, refund, automatic charge or provider call.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.staff_mfa_verifications ADD COLUMN billing_command_digest text
  CHECK(billing_command_digest IS NULL OR billing_command_digest ~ '^[a-f0-9]{64}$');
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  SELECT 'billing.'||kind,'security','directory','cofounder',true FROM unnest(ARRAY['confirm','reject']) kind;
CREATE TABLE app_private.billing_reconciliations (
  payment_id uuid PRIMARY KEY REFERENCES app_private.payments(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK(decision IN('confirmed','rejected')),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object' AND octet_length(command::text)<=4096),
  recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)),
  period_starts_at timestamptz, period_ends_at timestamptz,
  period_rule text NOT NULL CHECK(period_rule='reviewed_explicit_calendar_month'),
  notice_state text NOT NULL CHECK(notice_state IN('account_only','queued')),
  recipient_email text CHECK(recipient_email IS NULL OR length(recipient_email) BETWEEN 3 AND 254),
  CHECK((notice_state='queued' AND recipient_email IS NOT NULL) OR (notice_state='account_only' AND recipient_email IS NULL)),
  CHECK((decision='rejected' AND period_starts_at IS NULL AND period_ends_at IS NULL)
    OR (decision='confirmed' AND period_starts_at IS NOT NULL AND period_ends_at IS NOT NULL
      AND isfinite(period_starts_at) AND isfinite(period_ends_at) AND period_ends_at>period_starts_at))
);
CREATE INDEX billing_customer_period ON app_private.billing_reconciliations(customer_id,period_starts_at,period_ends_at) WHERE decision='confirmed';
CREATE INDEX billing_notice_queue ON app_private.billing_reconciliations(recorded_at,payment_id) WHERE notice_state='queued';
ALTER TABLE app_private.billing_reconciliations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.billing_reconciliations FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer,stratum_billing;
CREATE TRIGGER billing_reconciliation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.billing_reconciliations
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.require_billing_runtime(p_handle text,p_actor uuid,p_session uuid,p_write boolean)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_billing' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_billing','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed billing capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR ((NOT p_write OR p.role='editor')
      AND EXISTS(SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section='billing')))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current billing authority required'; END IF;
  RETURN own_session;
END;
$function$;
CREATE FUNCTION app_private.billing_record_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('record',app_private.payment_owned_projection(p.id),'code',c.code,'decision',r.decision,'notice',r.notice_state)
  FROM app_private.payments p LEFT JOIN app_private.payment_code_reservations c ON c.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
-- Keep customer source grants/signature unchanged; project a decision only when immutable native evidence exists.
ALTER FUNCTION app_private.payment_owned_projection(uuid) RENAME TO payment_agreement_projection;
CREATE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.payment_agreement_projection(p.id)||jsonb_build_object(
    'status',coalesce(r.decision,p.status),'version',CASE WHEN r.payment_id IS NULL THEN p.version ELSE 3 END,
    'subscription',CASE WHEN r.decision='confirmed' THEN jsonb_build_object('startsAt',r.period_starts_at,'endsAt',r.period_ends_at) ELSE NULL END)
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_blocks_creation(p_id uuid,p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=p.id)
    AND (p.status='submitted' OR p.due_at>p_now) FROM app_private.payments p WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.validate_billing_comparison(p_payment app_private.payments,p_actor uuid,p_command jsonb,p_rule text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE operation text; expected text[]; field text; observed timestamptz:=clock_timestamp(); paid timestamptz; starts timestamptz; ends timestamptz; zone text;
  current_policy app_private.customer_policies;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>4096
    OR p_rule IS DISTINCT FROM 'reviewed_explicit_calendar_month' OR p_rule IS DISTINCT FROM p_payment.policy_snapshot->>'periodRule' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed billing period contract required'; END IF;
  operation:=p_command->>'kind';
  expected:=CASE operation WHEN 'confirm' THEN ARRAY['kind','reference','version','reviewReference','conflictReviewReference','code','amountMinor','currency','tillNumber','paidAt','periodStartsAt','periodEndsAt','periodReviewReference']
    WHEN 'reject' THEN ARRAY['kind','reference','version','reviewReference','conflictReviewReference','reason'] END;
  IF expected IS NULL OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>cardinality(expected) OR NOT(p_command ?& expected)
    OR p_command->'version' IS DISTINCT FROM '2'::jsonb OR p_payment.status<>'submitted' OR p_payment.version<>2
    OR p_command->>'reference' IS DISTINCT FROM p_payment.reference THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact submitted obligation required'; END IF;
  FOREACH field IN ARRAY ARRAY['reviewReference','conflictReviewReference'] LOOP
    IF jsonb_typeof(p_command->field) IS DISTINCT FROM 'string' OR length(p_command->>field) NOT BETWEEN 1 AND 200
      OR p_command->>field<>btrim(p_command->>field) OR p_command->>field ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Genuine reconciliation review required'; END IF;
  END LOOP;
  IF p_command->>'reviewReference'=p_command->>'conflictReviewReference' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Separate conflict review required'; END IF;
  -- Trusted native identities, not caller-supplied names/customer IDs or an owner exception.
  IF p_actor=p_payment.customer_id OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_payment.customer_id)
    OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=p_payment.customer_id AND NOT is_test)
    OR EXISTS(SELECT 1 FROM app_private.customers c JOIN app_private.profiles a ON a.id=p_actor
      JOIN app_auth_bridge.users u ON u.id=p_actor WHERE c.id=p_payment.customer_id
        AND (lower(btrim(c.email))=lower(btrim(a.email)) OR lower(btrim(c.email))=lower(btrim(u.email)))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independent real-customer reconciliation required'; END IF;
  IF operation='reject' THEN
    IF jsonb_typeof(p_command->'reason') IS DISTINCT FROM 'string' OR p_command->>'reason' NOT IN('record_not_found','details_mismatch','duplicate_transfer','outside_due_policy') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed reconciliation reason required'; END IF;
    RETURN;
  END IF;
  current_policy:=app_private.customer_current_policy();
  IF current_policy.version IS NULL OR NOT app_private.customer_terms_current(p_payment.customer_id,current_policy)
    OR NOT EXISTS(SELECT 1 FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
      WHERE a.user_id=p_payment.customer_id AND a.acceptance_kind='terms' AND d.audience='customer' AND d.kind='terms'
        AND d.version=p_payment.price_snapshot->>'termsVersion' AND a.accepted_at<=p_payment.created_at)
    OR NOT EXISTS(SELECT 1 FROM app_private.customer_eligibility e WHERE e.user_id=p_payment.customer_id
      AND e.policy_version=current_policy.version AND e.basis=current_policy.eligibility_mode
      AND e.revoked_at IS NULL AND e.verified_at<=observed AND e.expires_at>observed) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained agreement terms and current reviewed eligibility required'; END IF;
  IF jsonb_typeof(p_command->'code') IS DISTINCT FROM 'string' OR NOT EXISTS(SELECT 1 FROM app_private.payment_code_reservations
      WHERE payment_id=p_payment.id AND customer_id=p_payment.customer_id AND code=p_command->>'code')
    OR p_command->'amountMinor' IS DISTINCT FROM p_payment.price_snapshot->'amountMinor' OR p_command->>'currency' IS DISTINCT FROM 'KES'
    OR p_command->>'tillNumber' IS DISTINCT FROM p_payment.policy_snapshot->>'tillNumber'
    OR jsonb_typeof(p_command->'periodReviewReference') IS DISTINCT FROM 'string' OR length(p_command->>'periodReviewReference') NOT BETWEEN 1 AND 200
    OR p_command->>'periodReviewReference'<>btrim(p_command->>'periodReviewReference') OR p_command->>'periodReviewReference' ~ '[[:cntrl:]]'
    OR p_command->>'periodReviewReference'=ANY(ARRAY[p_command->>'reviewReference',p_command->>'conflictReviewReference']) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact actual Till and separate period evidence required'; END IF;
  FOREACH field IN ARRAY ARRAY['paidAt','periodStartsAt','periodEndsAt'] LOOP
    IF jsonb_typeof(p_command->field) IS DISTINCT FROM 'string' OR length(p_command->>field)>64
      OR p_command->>field !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit finite billing instants required'; END IF;
  END LOOP;
  paid:=(p_command->>'paidAt')::timestamptz; starts:=(p_command->>'periodStartsAt')::timestamptz; ends:=(p_command->>'periodEndsAt')::timestamptz;
  zone:=p_payment.policy_snapshot->>'timezone';
  IF NOT isfinite(paid) OR NOT isfinite(starts) OR NOT isfinite(ends) OR paid<p_payment.created_at OR paid>p_payment.due_at OR paid>observed
    OR starts<paid OR starts>observed+interval '366 days' OR ends<=starts
    OR ends IS DISTINCT FROM (((starts AT TIME ZONE zone)+interval '1 month') AT TIME ZONE zone)
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations r WHERE r.customer_id=p_payment.customer_id AND r.decision='confirmed'
      AND r.payment_id<>p_payment.id AND r.period_starts_at<ends AND r.period_ends_at>starts) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Eligible nonoverlapping reviewed calendar month required'; END IF;
  -- Late transfers/refunds are not guessed from prose; they need separate future evidence-bound operations.
END;
$function$;
CREATE FUNCTION app_private.guard_billing_reconciliation() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions;
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=NEW.payment_id;
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,NEW.actor_id,proof.auth_session_id,true);
  IF payment.id IS NULL OR NEW.customer_id IS DISTINCT FROM payment.customer_id
    OR NEW.notice_state IS DISTINCT FROM (CASE payment.policy_snapshot->>'receiptDelivery' WHEN 'verified_email' THEN 'queued' ELSE 'account_only' END)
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
CREATE TRIGGER billing_reconciliation_insert BEFORE INSERT ON app_private.billing_reconciliations FOR EACH ROW EXECUTE FUNCTION app_private.guard_billing_reconciliation();
CREATE FUNCTION app_private.billing_commit_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE retained app_private.billing_reconciliations;
BEGIN
  SELECT * INTO retained FROM app_private.billing_reconciliations WHERE payment_id=NEW.payment_id;
  IF retained IS DISTINCT FROM NEW THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained billing evidence required'; END IF;
  PERFORM app_private.guard_billing_final(retained);
  RETURN NULL;
END;
$function$;
CREATE FUNCTION app_private.guard_billing_final(p_row app_private.billing_reconciliations) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; proof app_private.staff_mfa_verifications;
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=p_row.payment_id;
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=p_row.challenge_id;
  PERFORM app_private.require_billing_runtime(proof.session_digest,p_row.actor_id,proof.auth_session_id,true);
  IF proof.verified_at<=clock_timestamp()-interval '60 seconds' OR proof.verified_at>clock_timestamp()
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=p_row.actor_id AND target_id=p_row.payment_id
      AND operation='billing.'||(p_row.command->>'kind') AND outcome='committed' AND recorded_at>=p_row.recorded_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh final billing authority and audit required'; END IF;
  PERFORM app_private.validate_billing_comparison(payment,p_row.actor_id,p_row.command,p_row.period_rule);
END;
$function$;
CREATE CONSTRAINT TRIGGER billing_complete AFTER INSERT ON app_private.billing_reconciliations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.billing_commit_guard();
CREATE FUNCTION app_private.billing_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE kind text; cursor_id uuid; target_id uuid; rows jsonb; next_reference text;
BEGIN
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>256
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>2 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed billing read required'; END IF;
  kind:=p_command->>'kind';
  IF kind='record' AND p_command ?& ARRAY['kind','reference'] THEN
    IF jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact billing reference required'; END IF;
    SELECT id INTO target_id FROM app_private.payments WHERE reference=p_command->>'reference';
    PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
    RETURN jsonb_build_object('state','record','evidence',app_private.billing_record_projection(target_id));
  ELSIF kind<>'list' OR NOT(p_command ?& ARRAY['kind','after']) OR jsonb_typeof(p_command->'after') NOT IN('string','null') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed list cursor required'; END IF;
  IF p_command->'after'<>'null'::jsonb THEN
    SELECT id INTO cursor_id FROM app_private.payments WHERE reference=p_command->>'after';
    IF cursor_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Retained billing cursor required'; END IF;
  END IF;
  WITH candidates AS MATERIALIZED(SELECT id,reference,row_number() OVER(ORDER BY id) AS n FROM app_private.payments
    WHERE cursor_id IS NULL OR id>cursor_id ORDER BY id LIMIT 31)
  SELECT coalesce(jsonb_agg(app_private.payment_owned_projection(id) ORDER BY id) FILTER(WHERE n<=30),'[]'::jsonb),
    (SELECT reference FROM candidates WHERE n=30 AND EXISTS(SELECT 1 FROM candidates WHERE n=31)) INTO rows,next_reference FROM candidates;
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
  RETURN jsonb_build_object('state','listed','records',rows,'next',next_reference);
END;
$function$;
CREATE FUNCTION app_private.billing_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; payment app_private.payments; target_customer uuid; verified timestamptz; observed timestamptz;
BEGIN
  own_session:=app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>4096
    OR jsonb_typeof(p_command->'reference') IS DISTINCT FROM 'string' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded billing change required'; END IF;
  SELECT customer_id INTO target_customer FROM app_private.payments WHERE reference=p_command->>'reference';
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Billing record unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO payment FROM app_private.payments WHERE reference=p_command->>'reference' FOR UPDATE;
  IF EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Reconciliation already retained'; END IF;
  PERFORM app_private.validate_billing_comparison(payment,p_actor,p_command,p_rule);
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own billing verification required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,billing_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'billing.'||(p_command->>'kind'),payment.reference,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.billing_reconciliations(payment_id,customer_id,decision,actor_id,challenge_id,command,recorded_at,period_starts_at,period_ends_at,period_rule,notice_state,recipient_email)
    VALUES(payment.id,payment.customer_id,CASE p_command->>'kind' WHEN 'confirm' THEN 'confirmed' WHEN 'activate_paystack' THEN 'confirmed' ELSE 'rejected' END,p_actor,p_challenge,p_command,observed,
      (p_command->>'periodStartsAt')::timestamptz,(p_command->>'periodEndsAt')::timestamptz,p_rule,
      CASE payment.policy_snapshot->>'receiptDelivery' WHEN 'verified_email' THEN 'queued' ELSE 'account_only' END,
      CASE WHEN payment.policy_snapshot->>'receiptDelivery'='verified_email' THEN (SELECT email FROM app_private.customers WHERE id=payment.customer_id) ELSE NULL END);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'billing.'||(p_command->>'kind'),payment.id,'committed',jsonb_build_object('version',3));
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  RETURN jsonb_build_object('state','committed','operation',p_command->>'kind','evidence',app_private.billing_record_projection(payment.id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_billing_runtime(text,uuid,uuid,boolean),app_private.billing_record_projection(uuid),
  app_private.payment_agreement_projection(uuid),app_private.payment_owned_projection(uuid),app_private.payment_blocks_creation(uuid,timestamptz),
  app_private.validate_billing_comparison(app_private.payments,uuid,jsonb,text),app_private.guard_billing_reconciliation(),app_private.billing_commit_guard(),
  app_private.guard_billing_final(app_private.billing_reconciliations),app_private.billing_read(text,uuid,uuid,jsonb),
  app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,stratum_payment_customer,stratum_billing;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
