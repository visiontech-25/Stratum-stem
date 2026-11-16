-- Retained Brevo callback evidence on the existing one-shot receipt attempts. NOT RUN, 2026-11-12.
-- After0070 then role0071; grant0072 follows. Direct201 acceptance remains distinct from callback evidence.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.billing_notice_attempts
  ADD COLUMN evidence_provider_id uuid UNIQUE,
  ADD COLUMN evidence_state text CHECK(evidence_state IN('provider_accepted','provider_delivered','failed','bounced','complained')),
  ADD COLUMN delivery_events jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT billing_notice_evidence_pair CHECK(
    jsonb_typeof(delivery_events)='array' AND jsonb_array_length(delivery_events)<=128 AND octet_length(delivery_events::text)<=65536
    AND ((evidence_provider_id IS NULL AND evidence_state IS NULL AND delivery_events='[]'::jsonb)
      OR (evidence_provider_id IS NOT NULL AND evidence_state IS NOT NULL AND jsonb_array_length(delivery_events)>0))
    AND (provider_id IS NULL OR evidence_provider_id IS NULL OR provider_id=evidence_provider_id));
CREATE INDEX billing_notice_event_ids ON app_private.billing_notice_attempts USING gin(delivery_events jsonb_path_ops);
REVOKE ALL ON app_private.billing_notice_attempts FROM PUBLIC,anon,authenticated,service_role,stratum_billing_evidence;

-- Shared lock always precedes customer/attempt locks; callback capability has no claim or sender permission.
CREATE FUNCTION app_private.require_billing_evidence() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_billing_evidence' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_billing_evidence','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed billing evidence capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
END;
$function$;
CREATE FUNCTION app_private.billing_evidence_precedence(p_old text,p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE WHEN p_old='complained' OR p_kind='complained' THEN 'complained'
    WHEN p_old='bounced' OR p_kind='bounced' THEN 'bounced'
    WHEN p_old='failed' OR p_kind='failed' THEN 'failed'
    WHEN p_old='provider_delivered' OR p_kind='provider_delivered' THEN 'provider_delivered' ELSE 'provider_accepted' END;
$function$;
CREATE OR REPLACE FUNCTION app_private.guard_billing_notice_attempt() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE event jsonb; occurrence timestamptz; customer_id uuid;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Billing attempt retained'; END IF;
  IF TG_OP='UPDATE' AND current_setting('role')='stratum_billing_evidence' THEN
    PERFORM app_private.require_billing_evidence();
    SELECT p.customer_id INTO customer_id FROM app_private.payments p WHERE p.id=NEW.payment_id;
    PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||customer_id::text,0));
    IF (to_jsonb(NEW)-ARRAY['evidence_provider_id','evidence_state','delivery_events']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['evidence_provider_id','evidence_state','delivery_events'])
      OR jsonb_typeof(NEW.delivery_events) IS DISTINCT FROM 'array'
      OR jsonb_array_length(NEW.delivery_events)<>jsonb_array_length(OLD.delivery_events)+1
      OR jsonb_array_length(NEW.delivery_events)>128 OR octet_length(NEW.delivery_events::text)>65536
      OR NEW.evidence_provider_id IS NULL OR NEW.evidence_state IS NULL
      OR OLD.evidence_provider_id IS NOT NULL AND NEW.evidence_provider_id IS DISTINCT FROM OLD.evidence_provider_id
      OR OLD.provider_id IS NOT NULL AND NEW.evidence_provider_id IS DISTINCT FROM OLD.provider_id
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(OLD.delivery_events) WITH ORDINALITY e(value,position)
        WHERE NEW.delivery_events->(e.position::integer-1) IS DISTINCT FROM e.value) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Append-only exact billing evidence required'; END IF;
    event:=NEW.delivery_events->-1;
    IF jsonb_typeof(event) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(event))<>6
      OR NOT(event ?& ARRAY['reference','attemptId','providerId','eventId','kind','occurredAt'])
      OR EXISTS(SELECT 1 FROM jsonb_each(event) e WHERE jsonb_typeof(e.value)<>'string')
      OR event->>'eventId' !~ '^brevo/[a-f0-9]{64}$'
      OR event->>'kind' NOT IN('provider_accepted','provider_delivered','failed','bounced','complained')
      OR (event->>'attemptId')::uuid IS DISTINCT FROM OLD.attempt_id
      OR (event->>'providerId')::uuid IS DISTINCT FROM NEW.evidence_provider_id
      OR NOT EXISTS(SELECT 1 FROM app_private.payments WHERE id=NEW.payment_id AND reference=event->>'reference')
      OR NEW.evidence_state IS DISTINCT FROM app_private.billing_evidence_precedence(OLD.evidence_state,event->>'kind') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact minimal billing event required'; END IF;
    occurrence:=(event->>'occurredAt')::timestamptz;
    IF NOT isfinite(occurrence) OR occurrence<OLD.attempted_at-interval '5 minutes' OR occurrence>clock_timestamp()+interval '5 minutes'
      OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts a WHERE a.payment_id<>NEW.payment_id
        AND (a.provider_id=NEW.evidence_provider_id OR a.evidence_provider_id=NEW.evidence_provider_id))
      OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts a WHERE a.delivery_events @>
        jsonb_build_array(jsonb_build_object('eventId',event->>'eventId'))) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Billing evidence conflict'; END IF;
    RETURN NEW;
  END IF;
  PERFORM app_private.require_billing_delivery();
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'attempted_unknown' OR NEW.provider_id IS NOT NULL OR NEW.accepted_at IS NOT NULL
      OR NEW.evidence_provider_id IS NOT NULL OR NEW.evidence_state IS NOT NULL OR NEW.delivery_events IS DISTINCT FROM '[]'::jsonb
      OR NEW.attempted_at>clock_timestamp() OR NEW.attempted_at<=clock_timestamp()-interval '10 seconds'
      OR NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations r JOIN app_private.customers c ON c.id=r.customer_id
        JOIN app_auth_bridge.users u ON u.id=c.id WHERE r.payment_id=NEW.payment_id AND r.notice_state='queued'
          AND c.email=r.recipient_email AND u.email=r.recipient_email AND u.email_confirmed_at IS NOT NULL
          AND u.email_confirmed_at<=clock_timestamp() AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact verified native billing recipient required'; END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['state','provider_id','accepted_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','provider_id','accepted_at'])
      OR OLD.state<>'attempted_unknown' OR NEW.state<>'provider_accepted' OR NEW.provider_id IS NULL OR NEW.accepted_at IS NULL
      OR NEW.accepted_at>clock_timestamp() OR NEW.accepted_at<=clock_timestamp()-interval '10 seconds'
      OR NEW.evidence_provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM NEW.evidence_provider_id
      OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts a WHERE a.payment_id<>NEW.payment_id
        AND (a.provider_id=NEW.provider_id OR a.evidence_provider_id=NEW.provider_id)) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One exact billing provider acceptance required'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION app_private.billing_notice_evidence(p_evidence jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.billing_notice_attempts; occurrence timestamptz; event jsonb; duplicate jsonb;
BEGIN
  PERFORM app_private.require_billing_evidence();
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object' OR octet_length(p_evidence::text)>2048
    OR (SELECT count(*) FROM jsonb_object_keys(p_evidence))<>6
    OR NOT(p_evidence ?& ARRAY['reference','attemptId','providerId','eventId','kind','occurredAt'])
    OR EXISTS(SELECT 1 FROM jsonb_each(p_evidence) e WHERE jsonb_typeof(e.value)<>'string')
    OR p_evidence->>'reference' !~ '^pay_[a-f0-9]{48}$' OR p_evidence->>'eventId' !~ '^brevo/[a-f0-9]{64}$'
    OR p_evidence->>'kind' NOT IN('provider_accepted','provider_delivered','failed','bounced','complained') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact minimal billing evidence required'; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE reference=p_evidence->>'reference';
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Billing evidence unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO attempt FROM app_private.billing_notice_attempts WHERE payment_id=payment.id FOR UPDATE;
  occurrence:=(p_evidence->>'occurredAt')::timestamptz;
  IF attempt.payment_id IS NULL OR attempt.attempt_id IS DISTINCT FROM (p_evidence->>'attemptId')::uuid
    OR NOT isfinite(occurrence) OR occurrence<attempt.attempted_at-interval '5 minutes' OR occurrence>clock_timestamp()+interval '5 minutes'
    OR attempt.provider_id IS NOT NULL AND attempt.provider_id IS DISTINCT FROM (p_evidence->>'providerId')::uuid
    OR attempt.evidence_provider_id IS NOT NULL AND attempt.evidence_provider_id IS DISTINCT FROM (p_evidence->>'providerId')::uuid THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained billing attempt required'; END IF;
  event:=p_evidence||jsonb_build_object('attemptId',attempt.attempt_id,'providerId',(p_evidence->>'providerId')::uuid,'occurredAt',occurrence);
  SELECT e.value INTO duplicate FROM app_private.billing_notice_attempts a CROSS JOIN LATERAL jsonb_array_elements(a.delivery_events) e
    WHERE a.delivery_events @> jsonb_build_array(jsonb_build_object('eventId',p_evidence->>'eventId')) AND e.value->>'eventId'=p_evidence->>'eventId';
  IF duplicate IS NOT NULL THEN
    IF NOT attempt.delivery_events @> jsonb_build_array(event) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Billing event conflict'; END IF;
    RETURN jsonb_build_object('state','evidence_recorded','reference',payment.reference,'attemptId',attempt.attempt_id,'delivery',attempt.evidence_state);
  END IF;
  IF jsonb_array_length(attempt.delivery_events)>=128 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Billing evidence capacity reached'; END IF;
  UPDATE app_private.billing_notice_attempts SET evidence_provider_id=(event->>'providerId')::uuid,
    evidence_state=app_private.billing_evidence_precedence(evidence_state,event->>'kind'),delivery_events=delivery_events||jsonb_build_array(event)
    WHERE payment_id=payment.id;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details)
    VALUES('billing.notice_evidence',payment.id,'committed',jsonb_build_object('kind',event->>'kind'));
  RETURN jsonb_build_object('state','evidence_recorded','reference',payment.reference,'attemptId',attempt.attempt_id,
    'delivery',app_private.billing_evidence_precedence(attempt.evidence_state,event->>'kind'));
END;
$function$;
CREATE FUNCTION app_private.billing_notice_evidence_commit() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE retained app_private.billing_notice_attempts; payment app_private.payments; event jsonb;
BEGIN
  IF NEW.delivery_events IS NOT DISTINCT FROM OLD.delivery_events THEN RETURN NULL; END IF;
  PERFORM app_private.require_billing_evidence();
  SELECT * INTO payment FROM app_private.payments WHERE id=NEW.payment_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO retained FROM app_private.billing_notice_attempts WHERE payment_id=NEW.payment_id;
  event:=NEW.delivery_events->-1;
  IF retained.attempt_id IS DISTINCT FROM NEW.attempt_id OR retained.attempted_at IS DISTINCT FROM NEW.attempted_at
    OR retained.evidence_provider_id IS DISTINCT FROM NEW.evidence_provider_id
    OR NOT retained.delivery_events @> jsonb_build_array(event)
    OR retained.evidence_state IS DISTINCT FROM app_private.billing_evidence_precedence(retained.evidence_state,event->>'kind')
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE target_id=NEW.payment_id AND operation='billing.notice_evidence'
      AND actor_id IS NULL AND outcome='committed' AND safe_details=jsonb_build_object('kind',event->>'kind')
      AND recorded_at>=transaction_timestamp() AND recorded_at<=clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained final billing evidence and audit required'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER billing_notice_evidence_complete AFTER UPDATE ON app_private.billing_notice_attempts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.billing_notice_evidence_commit();
CREATE OR REPLACE FUNCTION app_private.billing_record_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('record',app_private.payment_owned_projection(p.id),'code',c.code,'decision',r.decision,
    'notice',coalesce(n.evidence_state,n.state,r.notice_state),
    'provider',CASE WHEN a.success IS NULL THEN NULL ELSE jsonb_build_object('state','verified_transfer',
      'evidenceDigest',encode(sha256(convert_to(a.success::text,'UTF8')),'hex'),'amountMinor',a.success->'amountMinor','currency','KES',
      'paidAt',a.success->>'paidAt','verifiedAt',a.verified_at,'domain',a.domain) END)
  FROM app_private.payments p LEFT JOIN app_private.payment_code_reservations c ON c.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id LEFT JOIN app_private.billing_notice_attempts n ON n.payment_id=p.id
  LEFT JOIN app_private.paystack_attempts a ON a.payment_id=p.id WHERE p.id=p_id;
$function$;
REVOKE ALL ON FUNCTION app_private.require_billing_evidence(),app_private.billing_evidence_precedence(text,text),
  app_private.guard_billing_notice_attempt(),app_private.billing_notice_evidence(jsonb),app_private.billing_notice_evidence_commit(),app_private.billing_record_projection(uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing_evidence,stratum_billing_delivery,stratum_billing,stratum_payment_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
