-- Private billing sheet and append-only recorded costs after0053. NOT RUN, 2026-11-12.
-- Reuses billing authority/signatures, MFA replay and audit. No payment/provider/calendar integration.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

CREATE TABLE app_private.billing_cost_versions (
  id uuid NOT NULL, version integer NOT NULL CHECK(version BETWEEN 1 AND 100),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object' AND octet_length(command::text)<=4096),
  recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)), PRIMARY KEY(id,version)
);
ALTER TABLE app_private.billing_cost_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.billing_cost_versions FROM PUBLIC,anon,authenticated,service_role,stratum_billing;
CREATE TRIGGER billing_cost_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.billing_cost_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('billing.cost_save','security','directory','cofounder',true);

-- One row per original agreement; provider verification and period activation are not two collections.
-- Codes/contacts/private reviews never enter the sheet. Method is only as specific as retained evidence.
CREATE FUNCTION app_private.billing_sheet_source() RETURNS TABLE(
  id uuid, reference text, created_at timestamptz, method text, status text, agreement_minor bigint,
  collection_minor bigint, paid_at timestamptz, collection_source text,
  refund_minor bigint, refunded_at timestamptz, refund_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT p.id,p.reference,p.created_at,
    CASE WHEN a.payment_id IS NULL THEN 'mpesa_till' WHEN a.success->>'channel'='card' THEN 'paystack_card'
      WHEN a.success->>'channel'='mobile_money' THEN 'paystack_mobile_money' ELSE 'paystack' END,
    coalesce(r.decision,p.closed_as,p.status),(p.price_snapshot->>'amountMinor')::bigint,
    CASE WHEN a.success IS NOT NULL THEN (a.success->>'amountMinor')::bigint
      WHEN first_row.payment_id IS NOT NULL THEN (first_row.command->>'amountMinor')::bigint
      WHEN r.decision='confirmed' THEN (r.command->>'amountMinor')::bigint ELSE NULL END,
    CASE WHEN a.success IS NOT NULL THEN (a.success->>'paidAt')::timestamptz
      WHEN first_row.payment_id IS NOT NULL THEN (first_row.command->>'paidAt')::timestamptz
      WHEN r.decision='confirmed' THEN (r.command->>'paidAt')::timestamptz ELSE NULL END,
    CASE WHEN a.success IS NOT NULL THEN 'provider_verified'
      WHEN first_row.payment_id IS NOT NULL OR r.decision='confirmed' THEN 'operator_reviewed' ELSE NULL END,
    CASE WHEN completed.payment_id IS NOT NULL THEN (completed.command->>'amountMinor')::bigint ELSE NULL END,
    (completed.command->>'refundedAt')::timestamptz,
    CASE WHEN completed.payment_id IS NOT NULL THEN 'refund_recorded' WHEN authorized.payment_id IS NOT NULL THEN 'refund_authorized'
      WHEN first_row.payment_id IS NOT NULL THEN 'transfer_reviewed' ELSE 'not_recorded' END
  FROM app_private.payments p JOIN app_private.customers c ON c.id=p.customer_id AND NOT c.is_test
  LEFT JOIN app_private.paystack_attempts a ON a.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id
  LEFT JOIN app_private.billing_resolutions first_row ON first_row.payment_id=p.id AND first_row.version=1
  LEFT JOIN app_private.billing_resolutions authorized ON authorized.payment_id=p.id AND authorized.version=2
  LEFT JOIN app_private.billing_resolutions completed ON completed.payment_id=p.id AND completed.version=3
  WHERE a.payment_id IS NULL OR a.domain='live';
$function$;

CREATE FUNCTION app_private.guard_billing_cost() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions; fields jsonb; occurred timestamptz;
  observed timestamptz:=clock_timestamp(); previous app_private.billing_cost_versions;
BEGIN
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,NEW.actor_id,proof.auth_session_id,true);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=NEW.actor_id AND is_active AND membership_kind='cofounder')
    OR proof.user_id IS DISTINCT FROM NEW.actor_id OR proof.factor_id IS DISTINCT FROM own_session.auth_factor_id
    OR proof.operation IS DISTINCT FROM 'billing.cost_save' OR proof.target_key IS DISTINCT FROM NEW.id::text
    OR proof.billing_command_digest IS DISTINCT FROM encode(sha256(convert_to(NEW.command::text,'UTF8')),'hex')
    OR proof.verified_at IS NULL OR NOT isfinite(proof.verified_at) OR proof.verified_at<=observed-interval '60 seconds' OR proof.verified_at>observed
    OR proof.expires_at IS NULL OR NOT isfinite(proof.expires_at) OR proof.expires_at<=observed
    OR NEW.recorded_at>observed OR NEW.recorded_at<=observed-interval '10 seconds'
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges ch JOIN app_auth_bridge.mfa_factors f ON f.id=ch.factor_id
      WHERE ch.id=proof.challenge_id AND ch.factor_id=proof.factor_id AND ch.verified_at=proof.verified_at
        AND f.user_id=NEW.actor_id AND f.factor_type='totp' AND f.status='verified') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh exact cofounder cost authority required'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(NEW.command))<>4 OR NOT(NEW.command ?& ARRAY['kind','id','version','fields'])
    OR NEW.command->>'kind' IS DISTINCT FROM 'cost_save' OR NEW.command->>'id' IS DISTINCT FROM NEW.id::text
    OR NEW.command->'version' IS DISTINCT FROM to_jsonb(NEW.version-1) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact cost command required'; END IF;
  fields:=NEW.command->'fields';
  IF jsonb_typeof(fields) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(fields))<>6
    OR NOT(fields ?& ARRAY['category','amountMinor','paymentReference','occurredAt','note','reviewReference'])
    OR EXISTS(SELECT 1 FROM jsonb_each(fields) e WHERE jsonb_typeof(e.value) IS DISTINCT FROM
      CASE WHEN e.key='amountMinor' THEN 'number' WHEN e.key='paymentReference' AND e.value='null'::jsonb THEN 'null' ELSE 'string' END)
    OR fields->>'category' NOT IN('processor_fee','hardware','transport','venue','other')
    OR fields->>'amountMinor' !~ '^(0|[1-9][0-9]{0,8})$' OR (fields->>'amountMinor')::bigint NOT BETWEEN 0 AND 100000000
    OR NEW.version=1 AND (fields->>'amountMinor')::bigint=0
    OR length(fields->>'note') NOT BETWEEN 1 AND 500 OR length(fields->>'reviewReference') NOT BETWEEN 1 AND 200
    OR fields->>'note' IS DISTINCT FROM btrim(fields->>'note') OR fields->>'reviewReference' IS DISTINCT FROM btrim(fields->>'reviewReference')
    OR fields->>'note' ~ '[[:cntrl:]]' OR fields->>'reviewReference' ~ '[[:cntrl:]]'
    OR length(fields->>'occurredAt')>64 OR fields->>'occurredAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Actual bounded cost fields required'; END IF;
  occurred:=(fields->>'occurredAt')::timestamptz;
  IF NOT isfinite(occurred) OR occurred>observed THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Actual cost instant required'; END IF;
  IF fields->>'category'='processor_fee' THEN
    IF (SELECT count(*) FROM (SELECT id FROM app_private.payments LIMIT 10001) bounded)>10000 THEN
      RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Fee collection lookup exceeds bounded work'; END IF;
    IF fields->>'paymentReference' IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.billing_sheet_source()
      WHERE reference=fields->>'paymentReference' AND collection_minor IS NOT NULL) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fee must bind recorded collection'; END IF;
  ELSIF fields->'paymentReference' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Operating cost has no payment selector'; END IF;
  IF TG_WHEN='BEFORE' THEN
    SELECT * INTO previous FROM app_private.billing_cost_versions WHERE id=NEW.id ORDER BY version DESC LIMIT 1;
    IF coalesce(previous.version,0)<>NEW.version-1 OR (SELECT count(*) FROM app_private.billing_cost_versions)>=10000 THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Cost history/version bound conflict'; END IF;
    IF EXISTS(SELECT 1 FROM app_private.billing_cost_versions WHERE id=NEW.id
      AND command->'fields'->>'reviewReference'=fields->>'reviewReference') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='New genuine correction review required'; END IF;
  ELSE
    IF NOT EXISTS(SELECT 1 FROM app_private.billing_cost_versions WHERE id=NEW.id AND version=NEW.version AND command=NEW.command
      AND actor_id=NEW.actor_id AND challenge_id=NEW.challenge_id AND recorded_at=NEW.recorded_at)
      OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=NEW.actor_id AND target_id=NEW.id
        AND operation='billing.cost_save' AND outcome='committed' AND safe_details=jsonb_build_object('version',NEW.version)
        AND recorded_at>=NEW.recorded_at AND recorded_at<=observed) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Complete cost/audit evidence required'; END IF;
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER billing_cost_insert BEFORE INSERT ON app_private.billing_cost_versions FOR EACH ROW EXECUTE FUNCTION app_private.guard_billing_cost();
CREATE CONSTRAINT TRIGGER billing_cost_complete AFTER INSERT ON app_private.billing_cost_versions DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_billing_cost();

ALTER FUNCTION app_private.billing_read(text,uuid,uuid,jsonb) RENAME TO billing_before_sheet_read;
ALTER FUNCTION app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) RENAME TO billing_before_sheet_change;
REVOKE ALL ON FUNCTION app_private.billing_before_sheet_read(text,uuid,uuid,jsonb),
  app_private.billing_before_sheet_change(text,uuid,uuid,jsonb,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,stratum_billing;

-- Full filtered summary and one bounded page share this statement snapshot under the shared lock.
-- All recorded costs use only the date scope. A filtered method/status cannot yield company-wide surplus.
CREATE FUNCTION app_private.billing_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE rows jsonb; next_id uuid; after_id uuid; filters jsonb; starts timestamptz; ends timestamptz; reply jsonb; writable boolean;
BEGIN
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
  IF p_command->>'kind' NOT IN('sheet','costs','cost_record') OR p_command->>'kind' IS NULL THEN
    RETURN app_private.billing_before_sheet_read(p_handle,p_actor,p_session,p_command); END IF;
  writable:=EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder');
  IF p_command->>'kind'='cost_record' THEN
    IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>2
      OR NOT(p_command ?& ARRAY['kind','id']) OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
      OR p_command->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact cost selector required'; END IF;
    SELECT jsonb_build_object('id',id,'version',version,'fields',command->'fields','recordedAt',recorded_at) INTO rows
      FROM app_private.billing_cost_versions WHERE id=(p_command->>'id')::uuid ORDER BY version DESC LIMIT 1;
    PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
    RETURN jsonb_build_object('state','cost_record','record',rows,'canWrite',writable);
  END IF;
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>1024
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'after') NOT IN('string','null') OR NOT(p_command ? 'after')
    OR p_command->>'after' IS NOT NULL AND p_command->>'after' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed sheet cursor required'; END IF;
  after_id:=(p_command->>'after')::uuid;
  writable:=EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder');
  IF p_command->>'kind'='costs' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>2 OR NOT(p_command ?& ARRAY['kind','after'])
      OR after_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.billing_cost_versions WHERE id=after_id) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Retained cost cursor required'; END IF;
    WITH current_costs AS MATERIALIZED(SELECT DISTINCT ON(id) id,version,command,recorded_at FROM app_private.billing_cost_versions ORDER BY id,version DESC),
    page AS MATERIALIZED(SELECT *,row_number() OVER(ORDER BY id) AS n FROM current_costs WHERE after_id IS NULL OR id>after_id ORDER BY id LIMIT 31)
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'version',version,'fields',command->'fields','recordedAt',recorded_at) ORDER BY id) FILTER(WHERE n<=30),'[]'::jsonb),
      (SELECT id FROM page WHERE n=30 AND EXISTS(SELECT 1 FROM page WHERE n=31)) INTO rows,next_id FROM page;
    PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
    RETURN jsonb_build_object('state','costs','records',rows,'next',next_id,'canWrite',writable);
  END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','after','filter'])
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed report required'; END IF;
  filters:=p_command->'filter';
  IF jsonb_typeof(filters) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(filters))<>5
    OR NOT(filters ?& ARRAY['from','to','timezone','method','status'])
    OR EXISTS(SELECT 1 FROM jsonb_each(filters) e WHERE jsonb_typeof(e.value) IS DISTINCT FROM
      CASE WHEN e.key IN('method','status') AND e.value='null'::jsonb THEN 'null' ELSE 'string' END)
    OR length(filters->>'from')>64 OR length(filters->>'to')>64 OR length(filters->>'timezone')>80
    OR filters->>'from' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    OR filters->>'to' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=filters->>'timezone')
    OR filters->>'method' IS NOT NULL AND filters->>'method' NOT IN('mpesa_till','paystack','paystack_card','paystack_mobile_money')
    OR filters->>'status' IS NOT NULL AND filters->>'status' NOT IN('pending','submitted','confirmed','rejected','cancelled','expired') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit date/method/status scope required'; END IF;
  starts:=(filters->>'from')::timestamptz; ends:=(filters->>'to')::timestamptz;
  IF NOT isfinite(starts) OR NOT isfinite(ends) OR ends<=starts OR ends-starts>interval '366 days'
    OR (SELECT count(*) FROM (SELECT id FROM app_private.payments LIMIT 10001) bounded)>10000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Report scope exceeds bounded work'; END IF;
  WITH source AS MATERIALIZED(SELECT * FROM app_private.billing_sheet_source()),
  matched AS MATERIALIZED(SELECT * FROM source WHERE (filters->>'method' IS NULL OR method=filters->>'method')
    AND (filters->>'status' IS NULL OR status=filters->>'status')
    AND (created_at>=starts AND created_at<ends OR paid_at>=starts AND paid_at<ends OR refunded_at>=starts AND refunded_at<ends)),
  page AS MATERIALIZED(SELECT *,row_number() OVER(ORDER BY id) AS n FROM matched WHERE after_id IS NULL OR id>after_id ORDER BY id LIMIT 31),
  costs AS MATERIALIZED(SELECT DISTINCT ON(id) id,command->'fields' AS fields FROM app_private.billing_cost_versions ORDER BY id,version DESC),
  totals AS(SELECT count(*) AS count,
    coalesce(sum(agreement_minor) FILTER(WHERE created_at>=starts AND created_at<ends),0) AS agreements,
    coalesce(sum(collection_minor) FILTER(WHERE paid_at>=starts AND paid_at<ends),0) AS collected,
    coalesce(sum(refund_minor) FILTER(WHERE refunded_at>=starts AND refunded_at<ends),0) AS refunded,
    count(*) FILTER(WHERE collection_minor IS NULL) AS unresolved FROM matched),
  expenses AS(SELECT coalesce(sum((fields->>'amountMinor')::bigint) FILTER(WHERE fields->>'category'='processor_fee'),0) AS fees,
    coalesce(sum((fields->>'amountMinor')::bigint) FILTER(WHERE fields->>'category'<>'processor_fee'),0) AS operating
    FROM costs WHERE (fields->>'occurredAt')::timestamptz>=starts AND (fields->>'occurredAt')::timestamptz<ends)
  SELECT jsonb_build_object('state','sheet','filter',filters,'asOf',clock_timestamp(),'canWriteCosts',writable,
    'records',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'reference',reference,'createdAt',created_at,'method',method,'status',status,
      'agreementMinor',agreement_minor::text,'collectionMinor',collection_minor::text,'paidAt',paid_at,'collectionSource',collection_source,
      'refundMinor',refund_minor::text,'refundedAt',refunded_at,'refundState',refund_state) ORDER BY id) FROM page WHERE n<=30),'[]'::jsonb),
    'next',(SELECT id FROM page WHERE n=30 AND EXISTS(SELECT 1 FROM page WHERE n=31)),
    'summary',jsonb_build_object('matchedRecords',t.count,'unverifiedRecords',t.unresolved,'agreementMinor',t.agreements::text,
      'collectionMinor',t.collected::text,'refundMinor',t.refunded::text,'netMinor',(t.collected-t.refunded)::text,
      'feeMinor',e.fees::text,'operatingMinor',e.operating::text,
      'recordedSurplusMinor',CASE WHEN filters->'method'='null'::jsonb AND filters->'status'='null'::jsonb
        THEN (t.collected-t.refunded-e.fees-e.operating)::text ELSE NULL END,
      'coverage','retained_evidence_only','actualProfit',NULL)) INTO reply FROM totals t CROSS JOIN expenses e;
  IF after_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.billing_sheet_source() WHERE id=after_id
      AND (filters->>'method' IS NULL OR method=filters->>'method') AND (filters->>'status' IS NULL OR status=filters->>'status')
      AND (created_at>=starts AND created_at<ends OR paid_at>=starts AND paid_at<ends OR refunded_at>=starts AND refunded_at<ends)) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Same-filter retained report cursor required'; END IF;
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
  RETURN reply;
END;
$function$;

CREATE FUNCTION app_private.billing_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; verified timestamptz; observed timestamptz; target uuid; previous integer; row app_private.billing_cost_versions;
BEGIN
  own_session:=app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command->>'kind' IS DISTINCT FROM 'cost_save' THEN
    RETURN app_private.billing_before_sheet_change(p_handle,p_actor,p_session,p_command,p_challenge,p_factor,p_rule); END IF;
  IF p_rule IS DISTINCT FROM 'reviewed_explicit_calendar_month' OR jsonb_typeof(p_command) IS DISTINCT FROM 'object'
    OR octet_length(p_command::text)>4096 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>4
    OR NOT(p_command ?& ARRAY['kind','id','version','fields'])
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR p_command->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR p_command->>'version' !~ '^(0|[1-9][0-9]?)$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact versioned cost command required'; END IF;
  target:=(p_command->>'id')::uuid;
  SELECT coalesce(max(version),0) INTO previous FROM app_private.billing_cost_versions WHERE id=target;
  IF previous<>(p_command->>'version')::integer THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Cost version conflict'; END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own cost TOTP required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,billing_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'billing.cost_save',target::text,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.billing_cost_versions(id,version,actor_id,challenge_id,command,recorded_at)
    VALUES(target,previous+1,p_actor,p_challenge,p_command,observed) RETURNING * INTO row;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'billing.cost_save',target,'committed',jsonb_build_object('version',row.version));
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  RETURN jsonb_build_object('state','cost_committed','operation','cost_save','record',
    jsonb_build_object('id',row.id,'version',row.version,'fields',row.command->'fields','recordedAt',row.recorded_at));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.billing_sheet_source(),app_private.guard_billing_cost(),app_private.billing_read(text,uuid,uuid,jsonb),
  app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,stratum_billing;
GRANT EXECUTE ON FUNCTION app_private.billing_read(text,uuid,uuid,jsonb),app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) TO stratum_billing;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
