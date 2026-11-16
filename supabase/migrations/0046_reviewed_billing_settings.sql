-- Fixed reviewed billing policy after0045/grants0069. NOT RUN, 2026-11-11.
-- One immutable policy-history store; existing billing role, two signatures, own MFA ledger and audit.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.staff_mfa_verifications ADD COLUMN billing_settings_command_digest text
  CHECK(billing_settings_command_digest IS NULL OR billing_settings_command_digest ~ '^[a-f0-9]{64}$');
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  SELECT 'billing.policy_'||kind,'security','directory','cofounder',true FROM unnest(ARRAY['save','approve','publish','withdraw']) kind;
CREATE TABLE app_private.billing_policy_versions (
  version integer PRIMARY KEY CHECK(version BETWEEN 1 AND 2147483645),
  operation text NOT NULL CHECK(operation IN('policy_save','policy_approve','policy_publish','policy_withdraw')),
  fields jsonb NOT NULL CHECK(jsonb_typeof(fields)='object' AND octet_length(fields::text)<=18000),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at))
);
ALTER TABLE app_private.billing_policy_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.billing_policy_versions FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,stratum_paystack_checkout,stratum_paystack_webhook;
CREATE TRIGGER billing_policy_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.billing_policy_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.validate_billing_settings(p_fields jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF p_fields IS NULL OR jsonb_typeof(p_fields) IS DISTINCT FROM 'object' OR octet_length(p_fields::text)>18000
    OR (SELECT count(*) FROM jsonb_object_keys(p_fields))<>4 OR NOT(p_fields ?& ARRAY['policy','manualEnabled','paystackEnabled','renewalEnabled'])
    OR jsonb_typeof(p_fields->'manualEnabled') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_fields->'paystackEnabled') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_fields->'renewalEnabled') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed billing policy and method choices required'; END IF;
  PERFORM app_private.validate_payment_policy(p_fields->'policy');
END;
$function$;
-- Draft changes never replace the independent last publish/withdraw selection.
CREATE FUNCTION app_private.billing_settings_active() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE WHEN operation='policy_publish' THEN fields ELSE NULL END FROM app_private.billing_policy_versions
    WHERE operation IN('policy_publish','policy_withdraw') ORDER BY version DESC LIMIT 1;
$function$;
CREATE FUNCTION app_private.billing_settings_projection() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('version',version,'state',CASE operation WHEN 'policy_save' THEN 'draft' WHEN 'policy_approve' THEN 'approved'
    WHEN 'policy_publish' THEN 'published' ELSE 'withdrawn' END,'fields',fields,'published',app_private.billing_settings_active() IS NOT NULL)
  FROM app_private.billing_policy_versions ORDER BY version DESC LIMIT 1;
$function$;
-- The same validation runs at insertion and deferred COMMIT; no cached challenge/permission authority.
CREATE FUNCTION app_private.validate_billing_policy_row(p_row app_private.billing_policy_versions,p_final boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE previous app_private.billing_policy_versions; proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions;
  command jsonb; observed timestamptz; selected_operation text;
BEGIN
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=p_row.challenge_id;
  own_session:=app_private.require_billing_runtime(proof.session_digest,p_row.actor_id,proof.auth_session_id,true);
  observed:=clock_timestamp();
  SELECT * INTO previous FROM app_private.billing_policy_versions WHERE version=p_row.version-1;
  SELECT operation INTO selected_operation FROM app_private.billing_policy_versions
    WHERE version<p_row.version AND operation IN('policy_publish','policy_withdraw') ORDER BY version DESC LIMIT 1;
  IF p_final IS NULL OR p_row.version IS NULL OR p_row.operation IS NULL
    OR NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_row.actor_id AND membership_kind='cofounder' AND is_active)
    OR p_row.version<>coalesce(previous.version,0)+1 OR previous.version IS NULL AND p_row.operation<>'policy_save'
    OR p_row.operation='policy_approve' AND previous.operation IS DISTINCT FROM 'policy_save'
    OR p_row.operation='policy_publish' AND previous.operation IS DISTINCT FROM 'policy_approve'
    OR p_row.operation='policy_withdraw' AND selected_operation IS DISTINCT FROM 'policy_publish'
    OR p_row.operation NOT IN('policy_save','policy_approve','policy_publish','policy_withdraw')
    OR p_row.operation<>'policy_save' AND p_row.fields IS DISTINCT FROM previous.fields
    OR p_row.recorded_at IS NULL OR NOT isfinite(p_row.recorded_at) OR p_row.recorded_at>observed
    OR p_row.recorded_at<=observed-interval '10 seconds' OR previous.recorded_at>p_row.recorded_at
    OR NOT p_final AND (p_row.version<>coalesce((SELECT max(version) FROM app_private.billing_policy_versions),0)+1
      OR (SELECT count(*) FROM app_private.billing_policy_versions)>=1000)
    OR p_final AND (p_row.version IS DISTINCT FROM (SELECT max(version) FROM app_private.billing_policy_versions)
      OR NOT EXISTS(SELECT 1 FROM app_private.billing_policy_versions v WHERE v.version=p_row.version AND to_jsonb(v)=to_jsonb(p_row))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current cofounder and exact consecutive policy transition required'; END IF;
  PERFORM app_private.validate_billing_settings(p_row.fields);
  command:=jsonb_build_object('kind',p_row.operation,'version',p_row.version-1);
  IF p_row.operation='policy_save' THEN command:=command||jsonb_build_object('fields',p_row.fields); END IF;
  IF proof.challenge_id IS NULL OR proof.user_id IS DISTINCT FROM p_row.actor_id OR proof.factor_id IS DISTINCT FROM own_session.auth_factor_id
    OR proof.auth_session_id IS DISTINCT FROM own_session.auth_session_id OR proof.session_digest IS DISTINCT FROM own_session.handle_digest
    OR proof.target_key IS DISTINCT FROM 'billing_policy' OR proof.operation IS DISTINCT FROM 'billing.'||p_row.operation
    OR proof.billing_settings_command_digest IS DISTINCT FROM encode(sha256(convert_to(command::text,'UTF8')),'hex')
    OR proof.verified_at IS NULL OR NOT isfinite(proof.verified_at) OR proof.verified_at<=observed-interval '60 seconds'
    OR proof.verified_at>p_row.recorded_at OR proof.expires_at IS NULL OR NOT isfinite(proof.expires_at)
    OR proof.expires_at IS DISTINCT FROM proof.verified_at+interval '5 minutes' OR proof.expires_at<=observed
    OR proof.recorded_at IS NULL OR NOT isfinite(proof.recorded_at) OR proof.recorded_at<proof.verified_at OR proof.recorded_at>observed
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges c JOIN app_auth_bridge.mfa_factors f ON f.id=c.factor_id
      WHERE c.id=proof.challenge_id AND c.factor_id=proof.factor_id AND c.verified_at=proof.verified_at
        AND f.user_id=p_row.actor_id AND f.factor_type='totp' AND f.status='verified') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact fresh own policy proof required at insertion and commit'; END IF;
  IF p_row.operation='policy_save' AND (
    EXISTS(SELECT 1 FROM app_private.billing_policy_versions WHERE version<>p_row.version
      AND fields->'policy'->>'version'=p_row.fields->'policy'->>'version')
    OR EXISTS(SELECT 1 FROM app_private.payments WHERE policy_snapshot->>'version'=p_row.fields->'policy'->>'version'
      AND policy_snapshot IS DISTINCT FROM p_row.fields->'policy')
    OR EXISTS(SELECT 1 FROM app_private.billing_policy_versions WHERE version<>p_row.version
      AND fields->'policy'->>'reviewReference'=p_row.fields->'policy'->>'reviewReference')) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='New immutable policy version and genuine review required'; END IF;
  IF p_final AND (p_row.operation='policy_publish' AND app_private.billing_settings_active() IS DISTINCT FROM p_row.fields
    OR p_row.operation='policy_withdraw' AND app_private.billing_settings_active() IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=p_row.actor_id AND operation='billing.'||p_row.operation
      AND target_id IS NULL AND outcome='committed' AND safe_details=jsonb_build_object('version',p_row.version)
      AND isfinite(recorded_at) AND recorded_at>=p_row.recorded_at AND recorded_at<=observed)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Final exact policy publication and sanitized audit required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.billing_policy_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.validate_billing_policy_row(NEW,false);
  RETURN NEW;
END;
$function$;
CREATE TRIGGER billing_policy_insert BEFORE INSERT ON app_private.billing_policy_versions FOR EACH ROW EXECUTE FUNCTION app_private.billing_policy_guard();
CREATE FUNCTION app_private.billing_policy_complete() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.validate_billing_policy_row(NEW,true);
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER billing_policy_complete AFTER INSERT ON app_private.billing_policy_versions DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.billing_policy_complete();
ALTER FUNCTION app_private.billing_read(text,uuid,uuid,jsonb) RENAME TO billing_reconciliation_read;
ALTER FUNCTION app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text) RENAME TO billing_reconciliation_change;
REVOKE ALL ON FUNCTION app_private.billing_reconciliation_read(text,uuid,uuid,jsonb),
  app_private.billing_reconciliation_change(text,uuid,uuid,jsonb,uuid,uuid,text) FROM stratum_billing;
CREATE FUNCTION app_private.billing_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
  IF p_command=jsonb_build_object('kind','policy_current') THEN
    IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND membership_kind='cofounder' AND is_active) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cofounder policy read required'; END IF;
    RETURN jsonb_build_object('state','policy','record',app_private.billing_settings_projection());
  END IF;
  RETURN app_private.billing_reconciliation_read(p_handle,p_actor,p_session,p_command);
END;
$function$;
CREATE FUNCTION app_private.billing_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid,p_rule text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; previous app_private.billing_policy_versions; kind text; fields jsonb; verified timestamptz; observed timestamptz;
BEGIN
  own_session:=app_private.require_billing_runtime(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed billing object required'; END IF;
  kind:=p_command->>'kind';
  IF kind IN('confirm','reject','activate_paystack') THEN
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
  PERFORM app_private.validate_billing_settings(fields);
  observed:=clock_timestamp();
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
-- Resolve immutable method choices only from publication that existed when the agreement was created.
-- Legacy agreements without such evidence are readable, but gain no inferred method permission.
CREATE FUNCTION app_private.payment_agreed_methods(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('manual',coalesce((v.fields->>'manualEnabled')::boolean,false),
    'paystack',coalesce((v.fields->>'paystackEnabled')::boolean,false))
  FROM app_private.payments p LEFT JOIN LATERAL (
    SELECT fields FROM app_private.billing_policy_versions WHERE operation='policy_publish'
      AND fields->'policy'=p.policy_snapshot AND recorded_at<=p.created_at ORDER BY version DESC LIMIT 1
  ) v ON true WHERE p.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION app_private.payment_owned_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.payment_agreement_projection(p.id)||app_private.paystack_owned_projection(p.id)||jsonb_build_object(
    'status',coalesce(r.decision,p.closed_as,p.status),'version',CASE WHEN r.payment_id IS NOT NULL OR p.closed_as IS NOT NULL THEN 3 ELSE p.version END,
    'allowedMethods',app_private.payment_agreed_methods(p.id),
    'subscription',CASE WHEN r.decision='confirmed' THEN jsonb_build_object('startsAt',r.period_starts_at,'endsAt',r.period_ends_at) ELSE NULL END)
  FROM app_private.payments p LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id WHERE p.id=p_id;
$function$;
-- Existing payment_allows_manual_submission also protects checkout's untouched-evidence state.
-- Keep that helper method-neutral; the insertion guards below enforce the specific agreed method.
-- Retain the exact public/customer signature. The caller's legacy policy slot is now an inert empty object.
ALTER FUNCTION app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb) RENAME TO payment_customer_lifecycle_core;
REVOKE ALL ON FUNCTION app_private.payment_customer_lifecycle_core(uuid,uuid,text,timestamptz,jsonb,jsonb) FROM stratum_payment_customer;
CREATE FUNCTION app_private.payment_customer_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_command jsonb,p_policy jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE active jsonb; policy jsonb; kind text; c app_private.customer_operation_contexts; own app_private.customers;
  payment app_private.payments; cursor_id uuid; next_id uuid; next_reference text; rows jsonb; reply jsonb;
  methods jsonb; agreement_enabled boolean;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_payment_customer' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_payment_customer','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned payment capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  IF p_policy IS DISTINCT FROM '{}'::jsonb OR p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded command and native billing policy only'; END IF;
  kind:=p_command->>'kind'; active:=app_private.billing_settings_active(); policy:=active->'policy';
  methods:=jsonb_build_object('manual',coalesce((active->>'manualEnabled')::boolean,false),'paystack',coalesce((active->>'paystackEnabled')::boolean,false));
  agreement_enabled:=active IS NOT NULL AND ((methods->>'manual')::boolean OR (methods->>'paystack')::boolean);
  IF kind='payment_read' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','reference','after'])
      OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_command->'reference') NOT IN('string','null') OR jsonb_typeof(p_command->'after') NOT IN('string','null')
      OR p_command->'reference'<>'null'::jsonb AND (p_command->>'reference' !~ '^pay_[a-f0-9]{48}$' OR p_command->'after'<>'null'::jsonb)
      OR p_command->'after'<>'null'::jsonb AND p_command->>'after' !~ '^pay_[a-f0-9]{48}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned read selectors required'; END IF;
    c.user_id:=p_user; c.session_id:=p_session; c.verified_email:=p_email; c.expires_at:=p_expiry; c.operation:=kind;
    own:=app_private.customer_require_owned(c,false);
    IF own.is_test OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_user) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Separate real customer identity required'; END IF;
    IF p_command->'reference'<>'null'::jsonb THEN
      SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference';
      reply:=jsonb_build_object('state','payment','record',app_private.payment_owned_projection(payment.id));
    ELSE
      IF p_command->'after'<>'null'::jsonb THEN
        SELECT id INTO cursor_id FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'after';
        IF cursor_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Retained owned cursor required'; END IF;
      END IF;
      WITH candidates AS MATERIALIZED(SELECT id,row_number() OVER(ORDER BY id) AS n FROM app_private.payments
        WHERE customer_id=p_user AND (cursor_id IS NULL OR id>cursor_id) ORDER BY id LIMIT 31)
      SELECT coalesce(jsonb_agg(app_private.payment_owned_projection(id) ORDER BY id) FILTER(WHERE n<=30),'[]'::jsonb),
        (SELECT id FROM candidates WHERE n=30 AND EXISTS(SELECT 1 FROM candidates WHERE n=31)) INTO rows,next_id FROM candidates;
      SELECT reference INTO next_reference FROM app_private.payments WHERE id=next_id AND customer_id=p_user;
      reply:=jsonb_build_object('state','payments','records',rows,'next',next_reference);
    END IF;
    PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
    RETURN reply||jsonb_build_object('policyVersion',policy->>'version','agreementEnabled',agreement_enabled,
      'renewalEnabled',agreement_enabled AND coalesce((active->>'renewalEnabled')::boolean,false),'methods',methods);
  END IF;
  IF kind IN('payment_create','payment_renew') THEN
    -- A same-command replay uses the retained original policy, never reprices it to a later publication.
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND create_request=(p_command->>'requestId')::uuid;
    IF payment.id IS NOT NULL THEN policy:=payment.policy_snapshot;
    ELSIF NOT agreement_enabled OR kind='payment_renew' AND NOT coalesce((active->>'renewalEnabled')::boolean,false) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Reviewed published methods and renewal rule required'; END IF;
  ELSIF kind='payment_submit' THEN
    SELECT policy_snapshot INTO policy FROM app_private.payments WHERE customer_id=p_user AND reference=p_command->>'reference';
    IF policy IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned retained agreement required'; END IF;
  END IF;
  reply:=app_private.payment_customer_lifecycle_core(p_user,p_session,p_email,p_expiry,p_command,policy);
  IF kind='payment_renew' THEN
    -- The older renewal replay deliberately projects only the original agreement prefix.
    -- Attach retained method evidence without projecting its later provider/submission state.
    SELECT * INTO payment FROM app_private.payments WHERE customer_id=p_user AND create_request=(p_command->>'requestId')::uuid;
    IF payment.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Retained renewal agreement required'; END IF;
    reply:=jsonb_set(reply,'{record,allowedMethods}',app_private.payment_agreed_methods(payment.id),true);
  END IF;
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.payment_policy_creation_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE active jsonb;
BEGIN
  active:=app_private.billing_settings_active();
  IF active IS NULL OR NEW.policy_snapshot IS DISTINCT FROM active->'policy'
    OR NOT((active->>'manualEnabled')::boolean OR (active->>'paystackEnabled')::boolean)
    OR NEW.renewal_of IS NOT NULL AND NOT(active->>'renewalEnabled')::boolean
    OR NOT EXISTS(SELECT 1 FROM app_private.billing_policy_versions WHERE operation='policy_publish'
      AND fields=active AND recorded_at<=NEW.created_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current native published instructions required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER payment_native_policy BEFORE INSERT ON app_private.payments FOR EACH ROW EXECUTE FUNCTION app_private.payment_policy_creation_guard();
CREATE FUNCTION app_private.payment_method_evidence_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE method_key text;
BEGIN
  method_key:=CASE TG_TABLE_NAME WHEN 'paystack_attempts' THEN 'paystack' ELSE 'manual' END;
  IF NOT coalesce((app_private.payment_agreed_methods(NEW.payment_id)->>method_key)::boolean,false) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained agreement method permission required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER paystack_native_policy BEFORE INSERT ON app_private.paystack_attempts FOR EACH ROW EXECUTE FUNCTION app_private.payment_method_evidence_guard();
CREATE TRIGGER payment_manual_policy BEFORE INSERT ON app_private.payment_code_reservations FOR EACH ROW EXECUTE FUNCTION app_private.payment_method_evidence_guard();
REVOKE ALL ON FUNCTION app_private.validate_billing_settings(jsonb),app_private.billing_settings_active(),app_private.billing_settings_projection(),
  app_private.validate_billing_policy_row(app_private.billing_policy_versions,boolean),app_private.payment_agreed_methods(uuid),
  app_private.payment_owned_projection(uuid),app_private.payment_allows_manual_submission(uuid),
  app_private.billing_policy_guard(),app_private.billing_policy_complete(),app_private.payment_policy_creation_guard(),app_private.payment_method_evidence_guard(),
  app_private.billing_read(text,uuid,uuid,jsonb),app_private.billing_change(text,uuid,uuid,jsonb,uuid,uuid,text),
  app_private.payment_customer_operation(uuid,uuid,text,timestamptz,jsonb,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing,stratum_payment_customer,stratum_paystack_checkout,stratum_paystack_webhook;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
