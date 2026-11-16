-- Append-only unactivated manual transfer/refund resolution after0051. NOT RUN, 2026-11-12.
-- Original agreements, closure, reconciliation, codes and periods never change. No money sending or provider inference.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

ALTER FUNCTION app_private.validate_payment_policy(jsonb) RENAME TO payment_policy_before_refund;
CREATE FUNCTION app_private.validate_payment_policy(p_policy jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF p_policy IS NULL OR jsonb_typeof(p_policy) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed policy required'; END IF;
  IF p_policy ? 'refundHandling' AND p_policy->'refundHandling' IS DISTINCT FROM '{"rule":"reviewed_full_unactivated_manual"}'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit full unactivated manual refund rule required'; END IF;
  PERFORM app_private.payment_policy_before_refund(p_policy-'refundHandling');
END;
$function$;
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  SELECT 'billing.'||kind,'security','directory','cofounder',true FROM unnest(ARRAY['review_transfer','authorize_refund','record_refund']) kind;
CREATE TABLE app_private.billing_resolutions (
  payment_id uuid NOT NULL REFERENCES app_private.payments(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK(version BETWEEN 1 AND 3),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object' AND octet_length(command::text)<=4096),
  recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)),
  PRIMARY KEY(payment_id,version)
);
CREATE UNIQUE INDEX billing_resolution_transfer_code ON app_private.billing_resolutions((command->>'code')) WHERE version=1;
CREATE UNIQUE INDEX billing_resolution_refund_code ON app_private.billing_resolutions((command->>'refundCode')) WHERE version=3;
ALTER TABLE app_private.billing_resolutions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.billing_resolutions FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,
  stratum_paystack_checkout,stratum_paystack_webhook,stratum_billing_delivery,stratum_billing_evidence;
CREATE TRIGGER billing_resolution_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.billing_resolutions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();

-- One validator runs at insertion and deferred completion; references label actual operator evidence, not proof from a browser.
CREATE FUNCTION app_private.validate_billing_resolution(p_row app_private.billing_resolutions,p_final boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions;
  first_row app_private.billing_resolutions; authorized app_private.billing_resolutions; expected text[]; reviews text[]; field text;
  kind text; observed timestamptz:=clock_timestamp(); paid timestamptz; refunded timestamptz; projected jsonb;
BEGIN
  SELECT * INTO payment FROM app_private.payments WHERE id=p_row.payment_id;
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=p_row.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,p_row.actor_id,proof.auth_session_id,true);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  projected:=app_private.payment_owned_projection(payment.id);
  IF payment.id IS NULL OR proof.challenge_id IS NULL OR p_row.customer_id IS DISTINCT FROM payment.customer_id
    OR proof.user_id IS DISTINCT FROM p_row.actor_id OR proof.factor_id IS DISTINCT FROM own_session.auth_factor_id
    OR proof.target_key IS DISTINCT FROM payment.reference OR proof.operation IS DISTINCT FROM 'billing.'||(p_row.command->>'kind')
    OR proof.billing_command_digest IS DISTINCT FROM encode(sha256(convert_to(p_row.command::text,'UTF8')),'hex')
    OR proof.verified_at IS NULL OR NOT isfinite(proof.verified_at) OR proof.verified_at<=observed-interval '60 seconds' OR proof.verified_at>observed
    OR proof.expires_at IS NULL OR NOT isfinite(proof.expires_at) OR proof.expires_at<=observed
    OR p_row.recorded_at>observed OR p_row.recorded_at<=observed-interval '10 seconds'
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges c JOIN app_auth_bridge.mfa_factors f ON f.id=c.factor_id
      WHERE c.id=proof.challenge_id AND c.factor_id=proof.factor_id AND c.verified_at=proof.verified_at
        AND f.user_id=p_row.actor_id AND f.factor_type='totp' AND f.status='verified') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact fresh native resolution authority required'; END IF;
  IF p_row.actor_id=payment.customer_id OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=payment.customer_id)
    OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=payment.customer_id AND NOT is_test)
    OR EXISTS(SELECT 1 FROM app_private.customers c JOIN app_private.profiles a ON a.id=p_row.actor_id JOIN app_auth_bridge.users u ON u.id=p_row.actor_id
      WHERE c.id=payment.customer_id AND (lower(btrim(c.email))=lower(btrim(a.email)) OR lower(btrim(c.email))=lower(btrim(u.email))))
    OR EXISTS(SELECT 1 FROM app_private.paystack_attempts WHERE payment_id=payment.id)
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id AND decision='confirmed')
    OR NOT coalesce((app_private.payment_agreed_methods(payment.id)->>'manual')::boolean,false)
    OR projected->>'status' NOT IN('submitted','rejected','cancelled','expired')
    OR p_row.command->'version' IS DISTINCT FROM projected->'version'
    OR p_row.command->>'reference' IS DISTINCT FROM payment.reference THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independent exact unactivated manual agreement required'; END IF;
  kind:=p_row.command->>'kind';
  expected:=CASE kind
    WHEN 'review_transfer' THEN ARRAY['kind','reference','version','resolutionVersion','reviewReference','conflictReviewReference','payerReviewReference','code','amountMinor','currency','tillNumber','paidAt']
    WHEN 'authorize_refund' THEN ARRAY['kind','reference','version','resolutionVersion','reviewReference','conflictReviewReference','policyReviewReference']
    WHEN 'record_refund' THEN ARRAY['kind','reference','version','resolutionVersion','reviewReference','conflictReviewReference','recipientReviewReference','refundCode','refundedAt','amountMinor','currency'] END;
  IF expected IS NULL OR (SELECT count(*) FROM jsonb_object_keys(p_row.command))<>cardinality(expected) OR NOT(p_row.command ?& expected)
    OR EXISTS(SELECT 1 FROM jsonb_each(p_row.command) item WHERE jsonb_typeof(item.value) IS DISTINCT FROM CASE WHEN item.key IN('version','resolutionVersion','amountMinor') THEN 'number' ELSE 'string' END)
    OR p_row.version IS DISTINCT FROM (CASE kind WHEN 'review_transfer' THEN 1 WHEN 'authorize_refund' THEN 2 WHEN 'record_refund' THEN 3 END)
    OR p_row.command->'resolutionVersion' IS DISTINCT FROM to_jsonb(p_row.version-1)
    OR EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=payment.id AND version<p_row.version
      GROUP BY payment_id HAVING count(*)<>p_row.version-1)
    OR p_row.version>1 AND NOT EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=payment.id AND version=p_row.version-1) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact consecutive resolution command required'; END IF;
  reviews:=ARRAY['reviewReference','conflictReviewReference',CASE kind WHEN 'review_transfer' THEN 'payerReviewReference' WHEN 'authorize_refund' THEN 'policyReviewReference' ELSE 'recipientReviewReference' END];
  FOREACH field IN ARRAY reviews LOOP
    IF length(p_row.command->>field) NOT BETWEEN 1 AND 200 OR p_row.command->>field<>btrim(p_row.command->>field) OR p_row.command->>field ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Actual independent reviews required'; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT p_row.command->>key) FROM unnest(reviews) key)<>3 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Distinct resolution reviews required'; END IF;
  SELECT * INTO first_row FROM app_private.billing_resolutions WHERE payment_id=payment.id AND version=1;
  SELECT * INTO authorized FROM app_private.billing_resolutions WHERE payment_id=payment.id AND version=2;
  IF kind='review_transfer' THEN
    IF p_row.command->>'code' !~ '^[A-Z0-9]{10}$' OR p_row.command->>'currency'<>'KES'
      OR p_row.command->>'amountMinor' !~ '^[1-9][0-9]{0,8}$' OR (p_row.command->>'amountMinor')::bigint NOT BETWEEN 1 AND 100000000
      OR p_row.command->>'tillNumber' IS DISTINCT FROM payment.policy_snapshot->>'tillNumber'
      OR p_row.command->>'paidAt' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical actual manual transfer required'; END IF;
    paid:=(p_row.command->>'paidAt')::timestamptz;
    IF NOT isfinite(paid) OR paid<payment.created_at OR paid>observed
      OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE code=p_row.command->>'code' AND payment_id<>payment.id)
      OR EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id<>payment.id AND (command->>'code'=p_row.command->>'code' OR command->>'refundCode'=p_row.command->>'code')) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Actual unique retained transfer evidence required'; END IF;
  ELSE
    IF first_row.payment_id IS NULL OR payment.policy_snapshot->'refundHandling' IS DISTINCT FROM '{"rule":"reviewed_full_unactivated_manual"}'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Original explicit refund policy and transfer required'; END IF;
    PERFORM app_private.validate_payment_policy(payment.policy_snapshot);
    IF kind='record_refund' THEN
      IF authorized.payment_id IS NULL OR p_row.actor_id IN(first_row.actor_id,authorized.actor_id)
        OR p_row.command->>'refundCode' !~ '^[A-Z0-9]{10}$' OR p_row.command->>'currency'<>'KES'
        OR p_row.command->'amountMinor' IS DISTINCT FROM first_row.command->'amountMinor'
        OR p_row.command->>'refundedAt' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
        OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE code=p_row.command->>'refundCode')
        OR EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE command->>'code'=p_row.command->>'refundCode'
          OR (command->>'refundCode'=p_row.command->>'refundCode' AND payment_id<>payment.id))
        OR EXISTS(SELECT 1 FROM unnest(reviews) key WHERE p_row.command->>key IN(first_row.command->>'reviewReference',first_row.command->>'payerReviewReference',authorized.command->>'reviewReference',authorized.command->>'policyReviewReference')) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Different reviewer exact full refund and original-payer evidence required'; END IF;
      refunded:=(p_row.command->>'refundedAt')::timestamptz;
      IF NOT isfinite(refunded) OR refunded<authorized.recorded_at OR refunded<(first_row.command->>'paidAt')::timestamptz OR refunded>observed THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Actual post-authorization refund instant required'; END IF;
    END IF;
  END IF;
  IF p_final AND (NOT EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=p_row.payment_id AND version=p_row.version AND command=p_row.command AND actor_id=p_row.actor_id AND challenge_id=p_row.challenge_id AND recorded_at=p_row.recorded_at)
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=p_row.actor_id AND target_id=p_row.payment_id
      AND operation='billing.'||kind AND outcome='committed' AND safe_details=jsonb_build_object('resolutionVersion',p_row.version)
      AND recorded_at>=p_row.recorded_at AND recorded_at<=observed)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained complete resolution and sanitized audit required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.guard_billing_resolution() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.validate_billing_resolution(NEW,TG_WHEN='AFTER');
  IF TG_WHEN='AFTER' THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER billing_resolution_insert BEFORE INSERT ON app_private.billing_resolutions FOR EACH ROW EXECUTE FUNCTION app_private.guard_billing_resolution();
CREATE CONSTRAINT TRIGGER billing_resolution_complete AFTER INSERT ON app_private.billing_resolutions DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_billing_resolution();

-- Serialize both code domains. Closure is preserved: closed-case codes live only in resolution evidence.
CREATE FUNCTION app_private.billing_resolution_code_fence() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF TG_TABLE_NAME='payment_code_reservations' THEN
    IF EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE command->>'code'=NEW.code OR command->>'refundCode'=NEW.code) THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Permanent resolution code already retained'; END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=NEW.payment_id) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Resolution excludes new activation or rejection'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payment_resolution_code_fence BEFORE INSERT ON app_private.payment_code_reservations FOR EACH ROW EXECUTE FUNCTION app_private.billing_resolution_code_fence();
CREATE TRIGGER billing_resolution_reconciliation_fence BEFORE INSERT ON app_private.billing_reconciliations FOR EACH ROW EXECUTE FUNCTION app_private.billing_resolution_code_fence();

CREATE FUNCTION app_private.payment_resolution_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('version',last_row.version,'state',CASE last_row.version WHEN 1 THEN 'transfer_reviewed' WHEN 2 THEN 'refund_authorized' ELSE 'refund_recorded' END,
    'amountMinor',first_row.command->'amountMinor','currency','KES','paidAt',first_row.command->>'paidAt','refundedAt',last_row.command->>'refundedAt')
  FROM app_private.billing_resolutions first_row JOIN LATERAL(SELECT * FROM app_private.billing_resolutions WHERE payment_id=p_id ORDER BY version DESC LIMIT 1) last_row ON true
  WHERE first_row.payment_id=p_id AND first_row.version=1;
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.payment_agreement_projection(p.id)||app_private.paystack_owned_projection(p.id)||jsonb_build_object(
    'status',coalesce(r.decision,p.closed_as,p.status),'version',CASE WHEN r.payment_id IS NOT NULL OR p.closed_as IS NOT NULL THEN 3 ELSE p.version END,
    'allowedMethods',app_private.payment_agreed_methods(p.id),'receiptPreference',app_private.payment_receipt_selection(p.id),
    'resolution',app_private.payment_resolution_projection(p.id),
    'subscription',CASE WHEN r.decision='confirmed' THEN jsonb_build_object('startsAt',r.period_starts_at,'endsAt',r.period_ends_at) ELSE NULL END)
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_blocks_creation(p_id uuid,p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=p.id) THEN
    NOT EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=p.id AND version=3)
    WHEN r.payment_id IS NOT NULL THEN r.decision='confirmed' AND r.period_ends_at>p_now ELSE p.closed_as IS NULL END
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION app_private.billing_record_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('record',app_private.payment_owned_projection(p.id),'code',c.code,'decision',r.decision,
    'notice',coalesce(n.evidence_state,n.state,r.notice_state),'lateTransferHandling',p.policy_snapshot->'lateTransferHandling','refundHandling',p.policy_snapshot->'refundHandling',
    'resolutionEvidence',CASE WHEN first_row.payment_id IS NULL THEN NULL ELSE jsonb_build_object('code',first_row.command->>'code','tillNumber',first_row.command->>'tillNumber','refundCode',completed.command->>'refundCode') END,
    'provider',CASE WHEN a.success IS NULL THEN NULL ELSE jsonb_build_object('state','verified_transfer',
      'evidenceDigest',encode(sha256(convert_to(a.success::text,'UTF8')),'hex'),'amountMinor',a.success->'amountMinor','currency','KES',
      'paidAt',a.success->>'paidAt','verifiedAt',a.verified_at,'domain',a.domain) END)
  FROM app_private.payments p LEFT JOIN app_private.payment_code_reservations c ON c.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id LEFT JOIN app_private.billing_notice_attempts n ON n.payment_id=p.id
  LEFT JOIN app_private.paystack_attempts a ON a.payment_id=p.id
  LEFT JOIN app_private.billing_resolutions first_row ON first_row.payment_id=p.id AND first_row.version=1
  LEFT JOIN app_private.billing_resolutions completed ON completed.payment_id=p.id AND completed.version=3 WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.billing_resolution_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; payment app_private.payments; row app_private.billing_resolutions; verified timestamptz; observed timestamptz;
BEGIN
  own_session:=app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>4096
    OR p_rule IS DISTINCT FROM 'reviewed_explicit_calendar_month' OR p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed bounded manual resolution required'; END IF;
  SELECT * INTO payment FROM app_private.payments WHERE reference=p_command->>'reference';
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned agreement unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  SELECT * INTO payment FROM app_private.payments WHERE id=payment.id FOR UPDATE;
  row.version:=CASE p_command->>'kind' WHEN 'review_transfer' THEN 1 WHEN 'authorize_refund' THEN 2 WHEN 'record_refund' THEN 3 END;
  IF row.version IS NULL OR (SELECT coalesce(max(version),0) FROM app_private.billing_resolutions WHERE payment_id=payment.id)<>row.version-1 THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Resolution version conflict'; END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own resolution TOTP required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,billing_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'billing.'||(p_command->>'kind'),payment.reference,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.billing_resolutions(payment_id,customer_id,version,actor_id,challenge_id,command,recorded_at)
    VALUES(payment.id,payment.customer_id,row.version,p_actor,p_challenge,p_command,observed);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'billing.'||(p_command->>'kind'),payment.id,'committed',jsonb_build_object('resolutionVersion',row.version));
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  RETURN jsonb_build_object('state','committed','operation',p_command->>'kind','evidence',app_private.billing_record_projection(payment.id));
END;
$function$;

-- Preserve the two granted billing entrypoints; previous policy/reconciliation implementation is a nongranted core.
ALTER FUNCTION app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) RENAME TO billing_before_resolution;
REVOKE ALL ON FUNCTION app_private.billing_before_resolution(text,uuid,uuid,jsonb,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,stratum_billing;
CREATE FUNCTION app_private.billing_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command->>'kind' IN('review_transfer','authorize_refund','record_refund') THEN
    RETURN app_private.billing_resolution_change(p_handle,p_actor,p_session,p_command,p_challenge,p_factor,p_rule);
  END IF;
  RETURN app_private.billing_before_resolution(p_handle,p_actor,p_session,p_command,p_challenge,p_factor,p_rule);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.payment_policy_before_refund(jsonb),app_private.validate_payment_policy(jsonb),
  app_private.validate_billing_resolution(app_private.billing_resolutions,boolean),app_private.guard_billing_resolution(),
  app_private.billing_resolution_code_fence(),app_private.payment_resolution_projection(uuid),app_private.payment_owned_projection(uuid),
  app_private.payment_blocks_creation(uuid,timestamptz),app_private.billing_record_projection(uuid),
  app_private.billing_resolution_change(text,uuid,uuid,jsonb,uuid,uuid,text),app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,stratum_paystack_checkout,stratum_paystack_webhook,stratum_billing_delivery,stratum_billing_evidence;
GRANT EXECUTE ON FUNCTION app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) TO stratum_billing;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
