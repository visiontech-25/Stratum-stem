-- Customer-onboarding policy authoring only. Authored 2026-11-10, NOT RUN.
-- Requires original eight, customer/credential/media/profile/plan/legal publication/history branches,
-- then permissions0017. No eligibility, consent, acceptance or customer account is granted by publication.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
DO $guard$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='app_private.customer_policies'::regclass
    AND tgname='customer_policy_immutable' AND tgfoid='app_private.customer_immutable_document()'::regprocedure
    AND NOT tgisinternal AND tgenabled='O') THEN RAISE EXCEPTION 'Expected policy immutability baseline missing'; END IF;
END;
$guard$;
-- Same-statement one-way retirement only; the old shared helper/other triggers are untouched.
CREATE FUNCTION app_private.policy_retirement_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Policy history is immutable'; END IF;
  IF (pg_catalog.to_jsonb(NEW)-'retired_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD)-'retired_at')
    OR OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL OR NOT pg_catalog.isfinite(NEW.retired_at)
    OR NEW.retired_at<pg_catalog.statement_timestamp() OR NEW.retired_at<OLD.effective_at THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Policy history is immutable';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER customer_policy_immutable ON app_private.customer_policies;
CREATE TRIGGER customer_policy_immutable BEFORE UPDATE OR DELETE ON app_private.customer_policies
FOR EACH ROW EXECUTE FUNCTION app_private.policy_retirement_guard();
CREATE TABLE app_private.policy_records (
  id uuid PRIMARY KEY, version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483645),
  state text NOT NULL CHECK(state IN('draft','approved','published')),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=13000),
  published_policy_version text REFERENCES app_private.customer_policies(version) ON DELETE RESTRICT
);
CREATE TABLE app_private.policy_versions (
  id uuid NOT NULL REFERENCES app_private.policy_records(id) ON DELETE RESTRICT, version integer NOT NULL,
  state text NOT NULL CHECK(state IN('draft','approved','published')), payload jsonb NOT NULL,
  published_policy_version text REFERENCES app_private.customer_policies(version) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(), PRIMARY KEY(id,version)
);
CREATE TABLE app_private.policy_mfa_uses (
  challenge_id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  handle_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  record_id uuid NOT NULL, operation text NOT NULL CHECK(operation IN('save','approve','publish')),
  expected_version integer NOT NULL CHECK(expected_version>=0), recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE app_private.policy_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.policy_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.policy_mfa_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.policy_records,app_private.policy_versions,app_private.policy_mfa_uses
FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies;
CREATE FUNCTION app_private.require_policy_runtime(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  IF pg_catalog.current_setting('role')<>'stratum_policies' OR session_user=current_user
    OR NOT pg_catalog.pg_has_role(session_user,'stratum_policies','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Policy runtime unavailable';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cofounder policy authority required';
  END IF;
  RETURN own_session;
END;
$function$;
CREATE FUNCTION app_private.validate_policy_payload(p_payload jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE block jsonb; item jsonb; notice text;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>13000
    OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_payload))<>8
    OR NOT(p_payload ?& ARRAY['policyVersion','noticeBlocks','consentNoticeVersion','termsId','privacyId','eligibilityMode','replacesPolicyVersion','reviewReference'])
    OR jsonb_typeof(p_payload->'policyVersion') IS DISTINCT FROM 'string' OR (p_payload->>'policyVersion') !~ '^[A-Za-z0-9._-]{1,80}$'
    OR jsonb_typeof(p_payload->'consentNoticeVersion') IS DISTINCT FROM 'string' OR (p_payload->>'consentNoticeVersion') !~ '^[A-Za-z0-9._-]{1,80}$'
    OR jsonb_typeof(p_payload->'termsId') IS DISTINCT FROM 'string' OR (p_payload->>'termsId') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_payload->'privacyId') IS DISTINCT FROM 'string' OR (p_payload->>'privacyId') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR p_payload->>'termsId'=p_payload->>'privacyId' OR p_payload->'eligibilityMode' IS DISTINCT FROM '"reviewed_adult_self"'::jsonb
    OR (p_payload->'replacesPolicyVersion'<>'null'::jsonb AND (jsonb_typeof(p_payload->'replacesPolicyVersion') IS DISTINCT FROM 'string'
      OR length(p_payload->>'replacesPolicyVersion') NOT BETWEEN 1 AND 80))
    OR jsonb_typeof(p_payload->'reviewReference') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(p_payload->>'reviewReference')) NOT BETWEEN 1 AND 200
    OR jsonb_typeof(p_payload->'noticeBlocks') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid policy fields';
  END IF;
  IF jsonb_array_length(p_payload->'noticeBlocks') NOT BETWEEN 1 AND 40 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid policy notice'; END IF;
  FOR block IN SELECT value FROM pg_catalog.jsonb_array_elements(p_payload->'noticeBlocks') LOOP
    IF jsonb_typeof(block) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(block))<>2
      OR jsonb_typeof(block->'type') IS DISTINCT FROM 'string' OR block->>'type' NOT IN('paragraph','heading','list') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid notice block';
    END IF;
    IF block->>'type'='list' THEN
      IF NOT(block ?& ARRAY['type','items']) OR jsonb_typeof(block->'items') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid notice list'; END IF;
      IF jsonb_array_length(block->'items') NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid notice list'; END IF;
      FOR item IN SELECT value FROM pg_catalog.jsonb_array_elements(block->'items') LOOP
        IF jsonb_typeof(item) IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(item#>>'{}')) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid notice item'; END IF;
      END LOOP;
    ELSIF NOT(block ?& ARRAY['type','text']) OR jsonb_typeof(block->'text') IS DISTINCT FROM 'string'
      OR length(pg_catalog.btrim(block->>'text')) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid notice text'; END IF;
  END LOOP;
  notice:=app_private.legal_body(pg_catalog.jsonb_build_object('blocks',p_payload->'noticeBlocks'));
  IF length(notice) NOT BETWEEN 1 AND 8000 OR octet_length(notice)>8000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Policy notice too large'; END IF;
END;
$function$;
CREATE FUNCTION app_private.policy_projection(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
SELECT pg_catalog.jsonb_build_object('id',r.id,'version',r.version,'state',r.state,'fields',r.payload,
  'publishedPolicyVersion',r.published_policy_version,
  'currentPolicy',EXISTS(SELECT 1 FROM app_private.customer_policies p WHERE p.version=r.published_policy_version AND p.retired_at IS NULL),
  'applicable',EXISTS(SELECT 1 FROM app_private.customer_policies p
    JOIN app_private.legal_documents t ON t.id=p.terms_id JOIN app_private.legal_documents n ON n.id=p.privacy_id
    WHERE p.version=r.published_policy_version AND p.retired_at IS NULL AND pg_catalog.isfinite(p.effective_at) AND p.effective_at<=pg_catalog.statement_timestamp()
      AND t.audience='customer' AND t.kind='terms' AND t.retired_at IS NULL AND pg_catalog.isfinite(t.effective_at) AND t.effective_at<=pg_catalog.statement_timestamp()
      AND n.audience='customer' AND n.kind='privacy' AND n.retired_at IS NULL AND pg_catalog.isfinite(n.effective_at) AND n.effective_at<=pg_catalog.statement_timestamp()))
FROM app_private.policy_records r WHERE r.id=p_id;
$function$;
CREATE FUNCTION app_private.policy_list(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE current_policy jsonb;
BEGIN
  PERFORM app_private.require_policy_runtime(p_handle,p_actor,p_session);
  SELECT pg_catalog.jsonb_build_object('version',version,'termsId',terms_id,'privacyId',privacy_id) INTO current_policy
    FROM app_private.customer_policies WHERE retired_at IS NULL;
  RETURN pg_catalog.jsonb_build_object('state','listed','records',COALESCE((SELECT pg_catalog.jsonb_agg(app_private.policy_projection(id) ORDER BY id)
    FROM app_private.policy_records),'[]'::jsonb),'currentPolicy',current_policy,
    'currentDocuments',COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',id,'kind',kind,'version',version,'title',title) ORDER BY kind)
      FROM app_private.legal_documents WHERE audience='customer' AND retired_at IS NULL),'[]'::jsonb));
END;
$function$;
CREATE FUNCTION app_private.policy_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.policy_records; predecessor app_private.customer_policies;
  terms app_private.legal_documents; privacy app_private.legal_documents; target_id uuid; operation text; expected_version bigint;
  payload jsonb; next_state text; published_version text; observed_time timestamptz; verified_time timestamptz;
BEGIN
  own_session:=app_private.require_policy_runtime(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>15000
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR (p_command->>'id') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR (p_command->>'version') !~ '^[0-9]{1,10}$'
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid policy command'; END IF;
  operation:=p_command->>'kind'; target_id:=(p_command->>'id')::uuid; expected_version:=(p_command->>'version')::bigint;
  IF operation NOT IN('save','approve','publish') OR expected_version NOT BETWEEN 0 AND 2147483644
    OR (operation='save' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ?& ARRAY['kind','id','version','fields'])))
    OR (operation<>'save' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','id','version']))) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid policy operation';
  END IF;
  SELECT * INTO target FROM app_private.policy_records WHERE id=target_id FOR UPDATE;
  IF target.id IS NULL THEN
    IF operation<>'save' OR expected_version<>0 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Policy version conflict'; END IF;
    IF (SELECT count(*) FROM app_private.policy_records)>=50 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Policy editor capacity reached'; END IF;
  ELSIF target.version<>expected_version THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Policy version conflict'; END IF;
  IF operation='approve' AND target.state IS DISTINCT FROM 'draft' OR operation='publish' AND target.state IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Invalid policy transition';
  END IF;
  payload:=CASE WHEN operation='save' THEN p_command->'fields' ELSE target.payload END;
  PERFORM app_private.validate_policy_payload(payload);
  IF operation IN('approve','publish') THEN
    SELECT * INTO predecessor FROM app_private.customer_policies WHERE retired_at IS NULL FOR UPDATE;
    SELECT * INTO terms FROM app_private.legal_documents WHERE id=(payload->>'termsId')::uuid FOR SHARE;
    SELECT * INTO privacy FROM app_private.legal_documents WHERE id=(payload->>'privacyId')::uuid FOR SHARE;
    IF predecessor.version IS DISTINCT FROM payload->>'replacesPolicyVersion'
      OR (predecessor.version IS NOT NULL AND (NOT pg_catalog.isfinite(predecessor.effective_at) OR predecessor.effective_at>pg_catalog.statement_timestamp()))
      OR terms.id IS NULL OR terms.audience<>'customer' OR terms.kind<>'terms' OR terms.retired_at IS NOT NULL
      OR NOT pg_catalog.isfinite(terms.effective_at) OR terms.effective_at>pg_catalog.statement_timestamp()
      OR privacy.id IS NULL OR privacy.audience<>'customer' OR privacy.kind<>'privacy' OR privacy.retired_at IS NOT NULL
      OR NOT pg_catalog.isfinite(privacy.effective_at) OR privacy.effective_at>pg_catalog.statement_timestamp()
      OR EXISTS(SELECT 1 FROM app_private.customer_policies WHERE version=payload->>'policyVersion') THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Policy predecessor or legal document conflict';
    END IF;
    -- A consent notice version identifies immutable notice text, never different wording on a later policy.
    IF EXISTS(SELECT 1 FROM app_private.customer_policies WHERE consent_notice_version=payload->>'consentNoticeVersion'
      AND notice IS DISTINCT FROM app_private.legal_body(pg_catalog.jsonb_build_object('blocks',payload->'noticeBlocks'))) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Consent notice version content conflict';
    END IF;
  END IF;
  observed_time:=pg_catalog.clock_timestamp();
  SELECT verified_at INTO verified_time FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at<=observed_time AND verified_at>observed_time-interval '60 seconds';
  IF NOT FOUND OR p_factor IS DISTINCT FROM own_session.auth_factor_id
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh policy verification required';
  END IF;
  INSERT INTO app_private.policy_mfa_uses(challenge_id,actor_id,handle_digest,record_id,operation,expected_version)
    VALUES(p_challenge,p_actor,p_handle,target_id,operation,expected_version);
  published_version:=target.published_policy_version;
  IF operation='publish' THEN
    IF predecessor.version IS NOT NULL THEN UPDATE app_private.customer_policies SET retired_at=observed_time WHERE version=predecessor.version; END IF;
    published_version:=payload->>'policyVersion';
    INSERT INTO app_private.customer_policies(version,notice,consent_notice_version,terms_id,privacy_id,approved_reference,eligibility_mode,effective_at,created_at)
    VALUES(published_version,app_private.legal_body(pg_catalog.jsonb_build_object('blocks',payload->'noticeBlocks')),payload->>'consentNoticeVersion',
      terms.id,privacy.id,payload->>'reviewReference','reviewed_adult_self',pg_catalog.statement_timestamp(),pg_catalog.statement_timestamp());
  END IF;
  next_state:=CASE operation WHEN 'save' THEN 'draft' WHEN 'approve' THEN 'approved' ELSE 'published' END;
  INSERT INTO app_private.policy_records(id,version,state,payload,published_policy_version) VALUES(target_id,expected_version+1,next_state,payload,published_version)
    ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,state=EXCLUDED.state,payload=EXCLUDED.payload,published_policy_version=EXCLUDED.published_policy_version;
  INSERT INTO app_private.policy_versions(id,version,state,payload,published_policy_version) VALUES(target_id,expected_version+1,next_state,payload,published_version);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'policy.'||operation,target_id,'committed',pg_catalog.jsonb_build_object('version',expected_version+1,'destination','customer.onboarding_policy'));
  RETURN pg_catalog.jsonb_build_object('state','committed','record',app_private.policy_projection(target_id));
END;
$function$;
CREATE FUNCTION app_private.policy_history_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$ BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Policy history is immutable'; END; $function$;
CREATE TRIGGER policy_versions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.policy_versions FOR EACH STATEMENT EXECUTE FUNCTION app_private.policy_history_guard();
CREATE TRIGGER policy_mfa_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.policy_mfa_uses FOR EACH STATEMENT EXECUTE FUNCTION app_private.policy_history_guard();
CREATE TRIGGER customer_policies_no_truncate BEFORE TRUNCATE ON app_private.customer_policies FOR EACH STATEMENT EXECUTE FUNCTION app_private.policy_history_guard();
CREATE FUNCTION app_private.guard_policy_challenge_replay()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  IF EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=NEW.challenge_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Policy verification already consumed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER staff_policy_challenge_replay BEFORE INSERT ON app_private.staff_mfa_verifications FOR EACH ROW EXECUTE FUNCTION app_private.guard_policy_challenge_replay();
CREATE TRIGGER media_policy_challenge_replay BEFORE INSERT ON app_private.media_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_policy_challenge_replay();
CREATE TRIGGER profile_policy_challenge_replay BEFORE INSERT ON app_private.profile_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_policy_challenge_replay();
CREATE TRIGGER plan_policy_challenge_replay BEFORE INSERT ON app_private.plan_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_policy_challenge_replay();
CREATE TRIGGER legal_policy_challenge_replay BEFORE INSERT ON app_private.legal_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_policy_challenge_replay();
REVOKE ALL ON FUNCTION app_private.policy_retirement_guard(),app_private.require_policy_runtime(text,uuid,uuid),app_private.validate_policy_payload(jsonb),
  app_private.policy_projection(uuid),app_private.policy_list(text,uuid,uuid),app_private.policy_change(text,uuid,uuid,jsonb,uuid,uuid),
  app_private.policy_history_guard(),app_private.guard_policy_challenge_replay()
FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
