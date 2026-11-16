-- Forward-only plans/pricing publication. Authored 2026-11-10, NOT VERIFIED/NOT RUN.
-- Requires original eight, media/profile branches, then permissions/0012_plan_role.sql.
-- No payment/subscription/provider table, checkout, mandate or existing agreement is changed.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.plan_records (
  id uuid PRIMARY KEY,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 2147483645),
  state text NOT NULL CHECK (state IN ('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16000)
);
CREATE TABLE app_private.plan_versions (
  id uuid NOT NULL REFERENCES app_private.plan_records(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY(id,version)
);
CREATE TABLE app_private.plan_publications (
  id uuid PRIMARY KEY REFERENCES app_private.plan_records(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  payload jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  FOREIGN KEY(id,version) REFERENCES app_private.plan_versions(id,version) ON DELETE RESTRICT
);
CREATE TABLE app_private.plan_mfa_uses (
  challenge_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  handle_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  plan_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('save','approve','publish','withdraw')),
  expected_version integer NOT NULL CHECK (expected_version>=0),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE app_private.plan_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.plan_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.plan_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.plan_mfa_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.plan_records,app_private.plan_versions,app_private.plan_publications,app_private.plan_mfa_uses
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans;

CREATE FUNCTION app_private.require_plan_runtime(p_handle text,p_actor uuid,p_session uuid,p_write boolean)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  IF pg_catalog.current_setting('role')<>'stratum_plans' OR session_user=current_user
    OR NOT pg_catalog.pg_has_role(session_user,'stratum_plans','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Plan runtime unavailable';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR ((NOT p_write OR p.role='editor') AND EXISTS(
      SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section='billing')))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Plan operation not permitted';
  END IF;
  RETURN own_session;
END;
$function$;
CREATE FUNCTION app_private.validate_plan_payload(p_payload jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE item jsonb; field_name text;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' OR octet_length(p_payload::text)>16000
    OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_payload))<>13
    OR NOT(p_payload ?& ARRAY['destination','name','description','amountMinor','currency','period','kitsIncluded','inclusions','exclusions','termsVersion','termsSummary','position','reviewReference'])
    OR p_payload->>'destination' IS DISTINCT FROM 'academy.subscription_plans'
    OR p_payload->>'currency' IS DISTINCT FROM 'KES' OR p_payload->>'period' IS DISTINCT FROM 'month'
    OR p_payload->'kitsIncluded' IS DISTINCT FROM 'false'::jsonb
    OR jsonb_typeof(p_payload->'name') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(p_payload->>'name')) NOT BETWEEN 1 AND 120
    OR jsonb_typeof(p_payload->'description') IS DISTINCT FROM 'string' OR length(p_payload->>'description')>1000
    OR jsonb_typeof(p_payload->'amountMinor') IS DISTINCT FROM 'number' OR (p_payload->>'amountMinor') !~ '^[0-9]{1,9}$'
    OR jsonb_typeof(p_payload->'position') IS DISTINCT FROM 'number' OR (p_payload->>'position') !~ '^[0-9]{1,3}$'
    OR jsonb_typeof(p_payload->'termsVersion') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(p_payload->>'termsVersion')) NOT BETWEEN 1 AND 80
    OR jsonb_typeof(p_payload->'termsSummary') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(p_payload->>'termsSummary')) NOT BETWEEN 1 AND 2000
    OR jsonb_typeof(p_payload->'reviewReference') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(p_payload->>'reviewReference')) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid plan fields';
  END IF;
  IF (p_payload->>'amountMinor')::bigint NOT BETWEEN 1 AND 100000000 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid plan amount';
  END IF;
  FOREACH field_name IN ARRAY ARRAY['inclusions','exclusions'] LOOP
    IF jsonb_typeof(p_payload->field_name) IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->field_name) NOT BETWEEN 1 AND 20 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid plan disclosures';
    END IF;
    FOR item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_payload->field_name) LOOP
      IF jsonb_typeof(item)<>'string' OR length(pg_catalog.btrim(item#>>'{}')) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid plan disclosure';
      END IF;
    END LOOP;
  END LOOP;
END;
$function$;
CREATE FUNCTION app_private.plan_projection(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
  SELECT pg_catalog.jsonb_build_object('id',id,'version',version,'state',state,'fields',payload,
    'published',EXISTS(SELECT 1 FROM app_private.plan_publications WHERE id=p_id)) FROM app_private.plan_records WHERE id=p_id;
$function$;
CREATE FUNCTION app_private.plan_list(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM app_private.require_plan_runtime(p_handle,p_actor,p_session,false);
  RETURN pg_catalog.jsonb_build_object('state','listed','records',COALESCE((SELECT pg_catalog.jsonb_agg(
    app_private.plan_projection(id) ORDER BY (payload->>'position')::integer,id) FROM app_private.plan_records),'[]'::jsonb));
END;
$function$;
CREATE FUNCTION app_private.plan_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.plan_records; target_id uuid; operation text;
  expected_version bigint; payload jsonb; next_state text; observed_time timestamptz; verified_time timestamptz;
BEGIN
  own_session:=app_private.require_plan_runtime(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command)<>'object' OR octet_length(p_command::text)>18000
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR (p_command->>'id') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR (p_command->>'version') !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid plan command';
  END IF;
  operation:=p_command->>'kind'; target_id:=(p_command->>'id')::uuid; expected_version:=(p_command->>'version')::bigint;
  IF operation IS NULL OR operation NOT IN ('save','approve','publish','withdraw') OR expected_version NOT BETWEEN 0 AND 2147483644
    OR (operation='save' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ?& ARRAY['kind','id','version','fields'])))
    OR (operation<>'save' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','id','version']))) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid plan operation';
  END IF;
  SELECT * INTO target FROM app_private.plan_records WHERE id=target_id FOR UPDATE;
  IF target.id IS NULL THEN
    IF operation<>'save' OR expected_version<>0 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Plan version conflict'; END IF;
    IF (SELECT count(*) FROM app_private.plan_records)>=100 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Plan catalogue capacity reached'; END IF;
  ELSIF target.version<>expected_version THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Plan version conflict';
  END IF;
  IF operation='approve' AND target.state IS DISTINCT FROM 'draft'
    OR operation='publish' AND target.state IS DISTINCT FROM 'approved'
    OR operation='withdraw' AND NOT EXISTS(SELECT 1 FROM app_private.plan_publications WHERE id=target_id) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Invalid plan publication transition';
  END IF;
  payload:=CASE WHEN operation='save' THEN p_command->'fields' ELSE target.payload END;
  IF operation<>'withdraw' THEN PERFORM app_private.validate_plan_payload(payload); END IF;
  IF operation IN ('approve','publish') AND NOT EXISTS(SELECT 1 FROM app_private.legal_documents
    WHERE audience='customer' AND kind='terms' AND version=payload->>'termsVersion'
      AND retired_at IS NULL AND effective_at<=pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current approved customer terms required';
  END IF;
  observed_time:=pg_catalog.clock_timestamp();
  SELECT verified_at INTO verified_time FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at<=observed_time AND verified_at>observed_time-interval '60 seconds';
  IF NOT FOUND OR p_factor IS DISTINCT FROM own_session.auth_factor_id
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh plan verification required';
  END IF;
  INSERT INTO app_private.plan_mfa_uses(challenge_id,actor_id,handle_digest,plan_id,operation,expected_version)
    VALUES(p_challenge,p_actor,p_handle,target_id,operation,expected_version);
  next_state:=CASE operation WHEN 'save' THEN 'draft' WHEN 'approve' THEN 'approved' WHEN 'publish' THEN 'published' ELSE 'withdrawn' END;
  INSERT INTO app_private.plan_records(id,version,state,payload) VALUES(target_id,expected_version+1,next_state,payload)
    ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,state=EXCLUDED.state,payload=EXCLUDED.payload;
  INSERT INTO app_private.plan_versions(id,version,state,payload) VALUES(target_id,expected_version+1,next_state,payload);
  IF operation='publish' THEN
    INSERT INTO app_private.plan_publications(id,version,payload,published_at) VALUES(target_id,expected_version+1,payload,observed_time)
      ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,payload=EXCLUDED.payload,published_at=EXCLUDED.published_at;
  ELSIF operation='withdraw' THEN DELETE FROM app_private.plan_publications WHERE id=target_id;
  END IF;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'plan.'||operation,target_id,'committed',pg_catalog.jsonb_build_object('version',expected_version+1,'destination','academy.subscription_plans'));
  RETURN pg_catalog.jsonb_build_object('state','committed','record',app_private.plan_projection(target_id));
END;
$function$;
CREATE FUNCTION app_private.plan_history_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Plan history is immutable'; END;
$function$;
CREATE TRIGGER plan_versions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.plan_versions FOR EACH STATEMENT EXECUTE FUNCTION app_private.plan_history_guard();
CREATE TRIGGER plan_mfa_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.plan_mfa_uses FOR EACH STATEMENT EXECUTE FUNCTION app_private.plan_history_guard();
CREATE FUNCTION app_private.guard_plan_challenge_replay()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  IF EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=NEW.challenge_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Plan verification already consumed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER staff_plan_challenge_replay BEFORE INSERT ON app_private.staff_mfa_verifications FOR EACH ROW EXECUTE FUNCTION app_private.guard_plan_challenge_replay();
CREATE TRIGGER media_plan_challenge_replay BEFORE INSERT ON app_private.media_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_plan_challenge_replay();
CREATE TRIGGER profile_plan_challenge_replay BEFORE INSERT ON app_private.profile_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_plan_challenge_replay();
CREATE FUNCTION public.read_published_plans()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('publicId',p.id,'version',p.version,'fields',p.payload-'reviewReference')
    ORDER BY (p.payload->>'position')::integer,p.id),'[]'::jsonb) FROM app_private.plan_publications p
    WHERE EXISTS(SELECT 1 FROM app_private.legal_documents WHERE audience='customer' AND kind='terms'
      AND version=p.payload->>'termsVersion' AND retired_at IS NULL AND effective_at<=pg_catalog.statement_timestamp());
$function$;
REVOKE ALL ON FUNCTION public.read_published_plans() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.require_plan_runtime(text,uuid,uuid,boolean),app_private.validate_plan_payload(jsonb),app_private.plan_projection(uuid),
  app_private.plan_list(text,uuid,uuid),app_private.plan_change(text,uuid,uuid,jsonb,uuid,uuid),app_private.plan_history_guard(),app_private.guard_plan_challenge_replay()
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
