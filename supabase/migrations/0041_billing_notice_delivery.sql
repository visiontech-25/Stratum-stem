-- One-shot billing receipt delivery after0040/grants0063 and role0064. NOT RUN, 2026-11-11.
-- Separate mutable provider-attempt evidence; immutable decision/period/recipient and permanent code stay intact.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.billing_notice_attempts (
  payment_id uuid PRIMARY KEY REFERENCES app_private.billing_reconciliations(payment_id) ON DELETE RESTRICT,
  attempt_id uuid NOT NULL UNIQUE,
  state text NOT NULL CHECK(state IN('attempted_unknown','provider_accepted')),
  attempted_at timestamptz NOT NULL CHECK(isfinite(attempted_at)),
  provider_id uuid UNIQUE, accepted_at timestamptz,
  CHECK((state='attempted_unknown' AND provider_id IS NULL AND accepted_at IS NULL)
    OR (state='provider_accepted' AND provider_id IS NOT NULL AND accepted_at IS NOT NULL AND isfinite(accepted_at) AND accepted_at>=attempted_at))
);
ALTER TABLE app_private.billing_notice_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.billing_notice_attempts FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,stratum_billing_delivery;
CREATE FUNCTION app_private.require_billing_delivery() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_billing_delivery' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_billing_delivery','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed billing sender required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
END;
$function$;
CREATE FUNCTION app_private.guard_billing_notice_attempt() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Billing attempt retained'; END IF;
  PERFORM app_private.require_billing_delivery();
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'attempted_unknown' OR NEW.provider_id IS NOT NULL OR NEW.accepted_at IS NOT NULL
      OR NEW.attempted_at>clock_timestamp() OR NEW.attempted_at<=clock_timestamp()-interval '10 seconds'
      OR NOT EXISTS(SELECT 1 FROM app_private.billing_reconciliations r JOIN app_private.customers c ON c.id=r.customer_id
        JOIN app_auth_bridge.users u ON u.id=c.id WHERE r.payment_id=NEW.payment_id AND r.notice_state='queued'
          AND c.email=r.recipient_email AND u.email=r.recipient_email AND u.email_confirmed_at IS NOT NULL
          AND u.email_confirmed_at<=clock_timestamp() AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact verified native billing recipient required'; END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['state','provider_id','accepted_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','provider_id','accepted_at'])
      OR OLD.state<>'attempted_unknown' OR NEW.state<>'provider_accepted' OR NEW.provider_id IS NULL OR NEW.accepted_at IS NULL
      OR NEW.accepted_at>clock_timestamp() OR NEW.accepted_at<=clock_timestamp()-interval '10 seconds' THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='One exact billing provider acceptance required'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER billing_attempt_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.billing_notice_attempts FOR EACH ROW EXECUTE FUNCTION app_private.guard_billing_notice_attempt();
CREATE TRIGGER billing_attempt_no_truncate BEFORE TRUNCATE ON app_private.billing_notice_attempts FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE OR REPLACE FUNCTION app_private.billing_record_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('record',app_private.payment_owned_projection(p.id),'code',c.code,'decision',r.decision,'notice',coalesce(a.state,r.notice_state))
  FROM app_private.payments p LEFT JOIN app_private.payment_code_reservations c ON c.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id LEFT JOIN app_private.billing_notice_attempts a ON a.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.billing_notice_claim(p_reference text,p_attempt uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.billing_reconciliations; payment app_private.payments;
BEGIN
  PERFORM app_private.require_billing_delivery();
  IF p_reference IS NULL OR p_reference !~ '^pay_[a-f0-9]{48}$' OR p_attempt IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact billing delivery reference required'; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE reference=p_reference;
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Billing receipt unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO target FROM app_private.billing_reconciliations WHERE payment_id=payment.id FOR UPDATE;
  IF target.payment_id IS NULL OR target.notice_state<>'queued' OR EXISTS(SELECT 1 FROM app_private.billing_notice_attempts WHERE payment_id=payment.id) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Fresh one-shot billing notice required'; END IF;
  INSERT INTO app_private.billing_notice_attempts(payment_id,attempt_id,state,attempted_at) VALUES(payment.id,p_attempt,'attempted_unknown',clock_timestamp());
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details) VALUES('billing.notice_claim',payment.id,'committed',jsonb_build_object('state','attempted_unknown'));
  RETURN jsonb_build_object('state','claimed','reference',payment.reference,'attemptId',p_attempt,'email',target.recipient_email,
    'decision',target.decision,'amountMinor',payment.price_snapshot->'amountMinor','currency','KES',
    'periodStartsAt',target.period_starts_at,'periodEndsAt',target.period_ends_at);
END;
$function$;
CREATE FUNCTION app_private.billing_notice_accept(p_reference text,p_attempt uuid,p_provider uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; attempt app_private.billing_notice_attempts;
BEGIN
  PERFORM app_private.require_billing_delivery();
  IF p_reference IS NULL OR p_reference !~ '^pay_[a-f0-9]{48}$' OR p_attempt IS NULL OR p_provider IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact billing provider evidence required'; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE reference=p_reference;
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Billing evidence unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO attempt FROM app_private.billing_notice_attempts WHERE payment_id=payment.id FOR UPDATE;
  IF attempt.attempt_id IS DISTINCT FROM p_attempt OR attempt.state IS DISTINCT FROM 'attempted_unknown' THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact unknown billing attempt required'; END IF;
  UPDATE app_private.billing_notice_attempts SET state='provider_accepted',provider_id=p_provider,accepted_at=clock_timestamp() WHERE payment_id=payment.id;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details) VALUES('billing.notice_accept',payment.id,'committed',jsonb_build_object('state','provider_accepted'));
  RETURN jsonb_build_object('state','evidence_recorded','reference',p_reference,'attemptId',p_attempt,'delivery','provider_accepted');
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_billing_delivery(),app_private.guard_billing_notice_attempt(),app_private.billing_record_projection(uuid),
  app_private.billing_notice_claim(text,uuid),app_private.billing_notice_accept(text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,stratum_billing_delivery;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
