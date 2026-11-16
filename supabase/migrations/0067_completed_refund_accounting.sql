-- Completed full refunds after0066. Money moves outside this application.
-- Reuses immutable billing_resolutions and the two billing entrypoints; no new role or paid ledger.
-- Version4 records actual returned money against a verified live collection. Approval alone is insufficient.
-- Original paid evidence, agreement status, service period and prior manual resolution remain retained.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

ALTER TABLE app_private.billing_resolutions DROP CONSTRAINT billing_resolutions_version_check;
ALTER TABLE app_private.billing_resolutions ADD CONSTRAINT billing_resolutions_version_check CHECK(version BETWEEN 1 AND 4);
CREATE UNIQUE INDEX billing_completed_refund_reference ON app_private.billing_resolutions((command->>'refundReference')) WHERE version=4;
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('billing.record_completed_refund','security','directory','cofounder',true);

ALTER FUNCTION app_private.validate_billing_resolution(app_private.billing_resolutions,boolean) RENAME TO validate_billing_resolution_before_completed;
CREATE FUNCTION app_private.validate_billing_resolution(p_row app_private.billing_resolutions,p_final boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE payment app_private.payments; proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions;
  collected record; observed timestamptz:=clock_timestamp(); refunded timestamptz; field text;
BEGIN
  IF p_row.version<>4 THEN
    PERFORM app_private.validate_billing_resolution_before_completed(p_row,p_final); RETURN;
  END IF;
  SELECT * INTO payment FROM app_private.payments WHERE id=p_row.payment_id;
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=p_row.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,p_row.actor_id,proof.auth_session_id,true);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF payment.id IS NULL OR p_row.customer_id IS DISTINCT FROM payment.customer_id
    OR NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_row.actor_id AND is_active AND membership_kind='cofounder')
    OR NOT EXISTS(SELECT 1 FROM app_private.customers WHERE id=payment.customer_id AND NOT is_test)
    OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=payment.customer_id)
    OR p_row.actor_id=payment.customer_id
    OR EXISTS(SELECT 1 FROM app_private.customers c JOIN app_private.profiles a ON a.id=p_row.actor_id
      JOIN app_auth_bridge.users u ON u.id=p_row.actor_id WHERE c.id=payment.customer_id
      AND (lower(btrim(c.email))=lower(btrim(a.email)) OR lower(btrim(c.email))=lower(btrim(u.email))))
    OR proof.challenge_id IS NULL OR proof.user_id IS DISTINCT FROM p_row.actor_id
    OR proof.factor_id IS DISTINCT FROM own_session.auth_factor_id OR proof.target_key IS DISTINCT FROM payment.reference
    OR proof.operation IS DISTINCT FROM 'billing.record_completed_refund'
    OR proof.billing_command_digest IS DISTINCT FROM encode(sha256(convert_to(p_row.command::text,'UTF8')),'hex')
    OR proof.verified_at IS NULL OR NOT isfinite(proof.verified_at) OR proof.verified_at<=observed-interval '60 seconds' OR proof.verified_at>observed
    OR proof.expires_at IS NULL OR NOT isfinite(proof.expires_at) OR proof.expires_at<=observed
    OR p_row.recorded_at>observed OR p_row.recorded_at<=observed-interval '10 seconds'
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges c JOIN app_auth_bridge.mfa_factors f ON f.id=c.factor_id
      WHERE c.id=proof.challenge_id AND c.factor_id=proof.factor_id AND c.verified_at=proof.verified_at
      AND f.user_id=p_row.actor_id AND f.factor_type='totp' AND f.status='verified') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh independent cofounder refund evidence required'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_row.command))<>10
    OR NOT(p_row.command ?& ARRAY['kind','reference','version','amountMinor','currency','refundedAt','refundReference','reviewReference','recipientReviewReference','conflictReviewReference'])
    OR EXISTS(SELECT 1 FROM jsonb_each(p_row.command) e WHERE jsonb_typeof(e.value) IS DISTINCT FROM
      CASE WHEN e.key IN('amountMinor','version') THEN 'number' ELSE 'string' END)
    OR p_row.command->>'kind' IS DISTINCT FROM 'record_completed_refund'
    OR p_row.command->>'reference' IS DISTINCT FROM payment.reference
    OR p_row.command->'version' IS DISTINCT FROM app_private.payment_owned_projection(payment.id)->'version'
    OR p_row.command->>'currency' IS DISTINCT FROM 'KES'
    OR p_row.command->>'amountMinor' !~ '^[1-9][0-9]{0,8}$'
    OR (p_row.command->>'amountMinor')::bigint>100000000
    OR p_row.command->>'refundedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+-][0-9]{2}:[0-9]{2})$'
    OR length(p_row.command->>'refundedAt')>64 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact completed-refund facts required'; END IF;
  FOREACH field IN ARRAY ARRAY['refundReference','reviewReference','recipientReviewReference','conflictReviewReference'] LOOP
    IF length(p_row.command->>field) NOT BETWEEN 1 AND 200 OR btrim(p_row.command->>field) IS DISTINCT FROM p_row.command->>field
      OR p_row.command->>field ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded actual review references required'; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT p_row.command->>key) FROM unnest(ARRAY['reviewReference','recipientReviewReference','conflictReviewReference']) key)<>3
    OR EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=payment.id AND version=3)
    OR EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=payment.id AND version=4
      AND (NOT p_final OR challenge_id IS DISTINCT FROM p_row.challenge_id OR command IS DISTINCT FROM p_row.command))
    OR EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=payment.id AND version IN(1,2) AND actor_id=p_row.actor_id)
    OR EXISTS(SELECT 1 FROM app_private.billing_reconciliations WHERE payment_id=payment.id AND actor_id=p_row.actor_id)
    OR EXISTS(SELECT 1 FROM app_private.payment_code_reservations WHERE code=p_row.command->>'refundReference')
    OR EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE command->>'code'=p_row.command->>'refundReference'
      OR command->>'refundCode'=p_row.command->>'refundReference') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independent nonduplicate refund evidence required'; END IF;
  SELECT * INTO collected FROM app_private.billing_sheet_source() WHERE id=payment.id;
  refunded:=(p_row.command->>'refundedAt')::timestamptz;
  IF collected.id IS NULL OR collected.collection_minor IS NULL
    OR collected.collection_minor IS DISTINCT FROM (p_row.command->>'amountMinor')::bigint
    OR NOT isfinite(refunded) OR refunded<collected.paid_at OR refunded>p_row.recorded_at THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Actual full refund must match a retained live collection'; END IF;
  IF p_final AND (NOT EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=p_row.payment_id
      AND version=4 AND command=p_row.command AND actor_id=p_row.actor_id AND challenge_id=p_row.challenge_id AND recorded_at=p_row.recorded_at)
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=p_row.actor_id AND target_id=p_row.payment_id
      AND operation='billing.record_completed_refund' AND outcome='committed' AND safe_details='{"refundVersion":4}'::jsonb
      AND recorded_at>=p_row.recorded_at AND recorded_at<=observed)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained refund and sanitized audit required'; END IF;
END;
$function$;

-- The original three-step manual display remains independent of the completed refund accounting row.
CREATE OR REPLACE FUNCTION app_private.payment_resolution_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('version',last_row.version,'state',CASE last_row.version WHEN 1 THEN 'transfer_reviewed'
    WHEN 2 THEN 'refund_authorized' ELSE 'refund_recorded' END,'amountMinor',first_row.command->'amountMinor',
    'currency','KES','paidAt',first_row.command->>'paidAt','refundedAt',last_row.command->>'refundedAt')
  FROM app_private.billing_resolutions first_row JOIN LATERAL(SELECT * FROM app_private.billing_resolutions
    WHERE payment_id=p_id AND version<=3 ORDER BY version DESC LIMIT 1) last_row ON true
  WHERE first_row.payment_id=p_id AND first_row.version=1;
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_blocks_creation(p_id uuid,p_now timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=p.id AND version<=3) THEN
    NOT EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=p.id AND version=3)
    WHEN r.payment_id IS NOT NULL THEN r.decision='confirmed' AND r.period_ends_at>p_now ELSE p.closed_as IS NULL END
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION app_private.billing_resolution_code_fence() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF TG_TABLE_NAME='payment_code_reservations' THEN
    IF EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE command->>'code'=NEW.code
      OR command->>'refundCode'=NEW.code OR command->>'refundReference'=NEW.code) THEN
      RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Permanent resolution code already retained'; END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM app_private.billing_resolutions WHERE payment_id=NEW.payment_id) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Resolution excludes new activation or rejection'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- Keep the customer receipt minimal; native ownership still determines who may read it.
ALTER FUNCTION app_private.payment_owned_projection(uuid) RENAME TO payment_owned_before_completed_refund;
CREATE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.payment_owned_before_completed_refund(p_id)||jsonb_build_object('completedRefund',(
    SELECT jsonb_build_object('amountMinor',command->'amountMinor','currency','KES',
      'refundedAt',command->>'refundedAt','recordedAt',recorded_at)
    FROM app_private.billing_resolutions WHERE payment_id=p_id AND version=4));
$function$;

ALTER FUNCTION app_private.billing_record_projection(uuid) RENAME TO billing_record_before_completed_refund;
CREATE FUNCTION app_private.billing_record_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.billing_record_before_completed_refund(p_id)||jsonb_build_object('completedRefund',(
    SELECT jsonb_build_object('amountMinor',command->'amountMinor','currency','KES','refundedAt',command->>'refundedAt',
      'recordedAt',recorded_at,'refundReference',command->>'refundReference','source','operator_reviewed')
    FROM app_private.billing_resolutions WHERE payment_id=p_id AND version=4));
$function$;

ALTER FUNCTION app_private.billing_sheet_source() RENAME TO billing_sheet_before_completed_refund;
CREATE FUNCTION app_private.billing_sheet_source() RETURNS TABLE(
  id uuid, reference text, created_at timestamptz, method text, status text, agreement_minor bigint,
  collection_minor bigint, paid_at timestamptz, collection_source text, refund_minor bigint,
  refunded_at timestamptz, refund_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT s.id,s.reference,s.created_at,s.method,s.status,s.agreement_minor,s.collection_minor,s.paid_at,s.collection_source,
    coalesce((r.command->>'amountMinor')::bigint,s.refund_minor),coalesce((r.command->>'refundedAt')::timestamptz,s.refunded_at),
    CASE WHEN r.payment_id IS NOT NULL THEN 'refund_recorded' ELSE s.refund_state END
  FROM app_private.billing_sheet_before_completed_refund() s
  LEFT JOIN app_private.billing_resolutions r ON r.payment_id=s.id AND r.version=4;
$function$;
ALTER FUNCTION app_private.billing_sheet_reporting_source() RENAME TO billing_reporting_before_completed_refund;
CREATE FUNCTION app_private.billing_sheet_reporting_source() RETURNS TABLE(
  id uuid, reference text, created_at timestamptz, method text, status text, agreement_minor bigint,
  collection_minor bigint, paid_at timestamptz, collection_source text, refund_minor bigint,
  refunded_at timestamptz, refund_state text, account_name text, collection_reference text,
  collection_recorded_at timestamptz, refund_reference text, refund_recorded_at timestamptz, refund_source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT s.id,s.reference,s.created_at,s.method,s.status,s.agreement_minor,s.collection_minor,s.paid_at,s.collection_source,
    s.refund_minor,s.refunded_at,s.refund_state,s.account_name,s.collection_reference,s.collection_recorded_at,
    coalesce(r.command->>'refundReference',s.refund_reference),coalesce(r.recorded_at,s.refund_recorded_at),
    CASE WHEN r.payment_id IS NOT NULL THEN 'operator_reviewed' ELSE s.refund_source END
  FROM app_private.billing_reporting_before_completed_refund() s
  LEFT JOIN app_private.billing_resolutions r ON r.payment_id=s.id AND r.version=4;
$function$;

ALTER FUNCTION app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) RENAME TO billing_before_completed_refund;
CREATE FUNCTION app_private.billing_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; payment app_private.payments; verified timestamptz; observed timestamptz;
BEGIN
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command->>'kind' IS DISTINCT FROM 'record_completed_refund' THEN
    RETURN app_private.billing_before_completed_refund(p_handle,p_actor,p_session,p_command,p_challenge,p_factor,p_rule); END IF;
  own_session:=app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  SELECT * INTO payment FROM app_private.payments WHERE reference=p_command->>'reference';
  IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained payment required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||payment.customer_id::text,0));
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT * INTO payment FROM app_private.payments WHERE id=payment.id FOR UPDATE;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own refund TOTP required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,billing_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'billing.record_completed_refund',payment.reference,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.billing_resolutions(payment_id,customer_id,version,actor_id,challenge_id,command,recorded_at)
    VALUES(payment.id,payment.customer_id,4,p_actor,p_challenge,p_command,clock_timestamp());
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'billing.record_completed_refund',payment.id,'committed','{"refundVersion":4}'::jsonb);
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  RETURN jsonb_build_object('state','committed','operation','record_completed_refund','evidence',app_private.billing_record_projection(payment.id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.validate_billing_resolution_before_completed(app_private.billing_resolutions,boolean),
  app_private.validate_billing_resolution(app_private.billing_resolutions,boolean),app_private.billing_record_before_completed_refund(uuid),
  app_private.payment_owned_before_completed_refund(uuid),app_private.payment_owned_projection(uuid),
  app_private.billing_record_projection(uuid),app_private.billing_sheet_before_completed_refund(),app_private.billing_sheet_source(),
  app_private.billing_reporting_before_completed_refund(),app_private.billing_sheet_reporting_source(),
  app_private.billing_before_completed_refund(text,uuid,uuid,jsonb,uuid,uuid,text),app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,stratum_paystack_checkout,stratum_paystack_webhook,
    stratum_billing_delivery,stratum_billing_evidence;
GRANT EXECUTE ON FUNCTION app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) TO stratum_billing;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
