-- Customer-only legal authoring/publication. Authored 2026-11-10, NOT RUN.
-- Prerequisites: original eight, customer/credential migrations0005-0007, media/profile/plan branches,
-- then permissions0014. New forward file; never rerun a fresh baseline or modify acceptance history.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
-- Replace only the legal-document trigger, not the shared customer-policy helper.
-- The previous guard compared NEW.retired_at with a later clock_timestamp() and rejected same-statement retirement.
DO $guard$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='app_private.legal_documents'::regclass
    AND tgname='legal_document_immutable' AND tgfoid='app_private.customer_immutable_document()'::regprocedure
    AND NOT tgisinternal AND tgenabled='O') THEN
    RAISE EXCEPTION 'Expected legal immutability baseline missing';
  END IF;
END;
$guard$;
CREATE FUNCTION app_private.legal_document_retirement_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Legal history is immutable'; END IF;
  IF (pg_catalog.to_jsonb(NEW)-'retired_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD)-'retired_at')
    OR OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL OR NOT pg_catalog.isfinite(NEW.retired_at)
    OR NEW.retired_at<pg_catalog.statement_timestamp() OR NEW.retired_at<OLD.effective_at THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Legal history is immutable';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER legal_document_immutable ON app_private.legal_documents;
CREATE TRIGGER legal_document_immutable BEFORE UPDATE OR DELETE ON app_private.legal_documents
FOR EACH ROW EXECUTE FUNCTION app_private.legal_document_retirement_guard();
CREATE TABLE app_private.legal_records (
  id uuid PRIMARY KEY,
  version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483645),
  state text NOT NULL CHECK(state IN('draft','approved','published')),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=22000),
  document_id uuid REFERENCES app_private.legal_documents(id) ON DELETE RESTRICT
);
CREATE TABLE app_private.legal_versions (
  id uuid NOT NULL REFERENCES app_private.legal_records(id) ON DELETE RESTRICT,
  version integer NOT NULL, state text NOT NULL CHECK(state IN('draft','approved','published')),
  payload jsonb NOT NULL, document_id uuid REFERENCES app_private.legal_documents(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(), PRIMARY KEY(id,version)
);
CREATE TABLE app_private.legal_mfa_uses (
  challenge_id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  handle_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  record_id uuid NOT NULL, operation text NOT NULL CHECK(operation IN('save','approve','publish')),
  expected_version integer NOT NULL CHECK(expected_version>=0), recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE app_private.legal_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.legal_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.legal_mfa_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.legal_records,app_private.legal_versions,app_private.legal_mfa_uses
FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal;
CREATE FUNCTION app_private.require_legal_runtime(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  IF pg_catalog.current_setting('role')<>'stratum_legal' OR session_user=current_user
    OR NOT pg_catalog.pg_has_role(session_user,'stratum_legal','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Legal runtime unavailable';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cofounder legal authority required';
  END IF;
  RETURN own_session;
END;
$function$;
CREATE FUNCTION app_private.legal_body(p_payload jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE block jsonb; item jsonb; pieces text[]:=ARRAY[]::text[]; list_text text;
BEGIN
  FOR block IN SELECT value FROM pg_catalog.jsonb_array_elements(p_payload->'blocks') LOOP
    IF block->>'type'='list' THEN
      list_text:='';
      FOR item IN SELECT value FROM pg_catalog.jsonb_array_elements(block->'items') LOOP
        list_text:=list_text||CASE WHEN list_text='' THEN '' ELSE E'\n' END||'- '||(item#>>'{}');
      END LOOP;
      pieces:=pg_catalog.array_append(pieces,list_text);
    ELSE pieces:=pg_catalog.array_append(pieces,block->>'text'); END IF;
  END LOOP;
  RETURN pg_catalog.array_to_string(pieces,E'\n\n');
END;
$function$;
CREATE FUNCTION app_private.validate_legal_payload(p_payload jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE block jsonb; item jsonb; body text;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>22000
    OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_payload))<>6
    OR NOT(p_payload ?& ARRAY['kind','documentVersion','title','blocks','reviewReference','replacesDocumentId'])
    OR jsonb_typeof(p_payload->'kind') IS DISTINCT FROM 'string' OR p_payload->>'kind' NOT IN('terms','privacy')
    OR jsonb_typeof(p_payload->'documentVersion') IS DISTINCT FROM 'string' OR (p_payload->>'documentVersion') !~ '^[A-Za-z0-9._-]{1,80}$'
    OR jsonb_typeof(p_payload->'title') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(p_payload->>'title')) NOT BETWEEN 1 AND 200
    OR jsonb_typeof(p_payload->'reviewReference') IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(p_payload->>'reviewReference')) NOT BETWEEN 1 AND 200
    OR (p_payload->'replacesDocumentId'<>'null'::jsonb AND (jsonb_typeof(p_payload->'replacesDocumentId') IS DISTINCT FROM 'string'
      OR (p_payload->>'replacesDocumentId') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'))
    OR jsonb_typeof(p_payload->'blocks') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal fields';
  END IF;
  IF jsonb_array_length(p_payload->'blocks') NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal blocks'; END IF;
  FOR block IN SELECT value FROM pg_catalog.jsonb_array_elements(p_payload->'blocks') LOOP
    IF jsonb_typeof(block) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(block))<>2
      OR jsonb_typeof(block->'type') IS DISTINCT FROM 'string' OR block->>'type' NOT IN('paragraph','heading','list') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal block';
    END IF;
    IF block->>'type'='list' THEN
      IF NOT(block ?& ARRAY['type','items']) OR jsonb_typeof(block->'items') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal list';
      END IF;
      IF jsonb_array_length(block->'items') NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal list'; END IF;
      FOR item IN SELECT value FROM pg_catalog.jsonb_array_elements(block->'items') LOOP
        IF jsonb_typeof(item) IS DISTINCT FROM 'string' OR length(pg_catalog.btrim(item#>>'{}')) NOT BETWEEN 1 AND 1000 THEN
          RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal list item';
        END IF;
      END LOOP;
    ELSIF NOT(block ?& ARRAY['type','text']) OR jsonb_typeof(block->'text') IS DISTINCT FROM 'string'
      OR length(pg_catalog.btrim(block->>'text')) NOT BETWEEN 1 AND 2000 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal text';
    END IF;
  END LOOP;
  body:=app_private.legal_body(p_payload);
  IF length(body) NOT BETWEEN 1 AND 100000 OR octet_length(body)>100000 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Legal body too large'; END IF;
END;
$function$;
CREATE FUNCTION app_private.legal_projection(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
SELECT pg_catalog.jsonb_build_object('id',r.id,'version',r.version,'state',r.state,'fields',r.payload,'documentId',r.document_id,
  'currentDocument',EXISTS(SELECT 1 FROM app_private.legal_documents d WHERE d.id=r.document_id
    AND d.audience='customer' AND d.retired_at IS NULL AND d.effective_at<=pg_catalog.statement_timestamp()))
FROM app_private.legal_records r WHERE r.id=p_id;
$function$;
CREATE FUNCTION app_private.legal_list(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM app_private.require_legal_runtime(p_handle,p_actor,p_session);
  RETURN pg_catalog.jsonb_build_object('state','listed','records',COALESCE((SELECT pg_catalog.jsonb_agg(
    app_private.legal_projection(id) ORDER BY id) FROM app_private.legal_records),'[]'::jsonb),
    'currentDocuments',COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',id,'kind',kind,'version',version,'title',title) ORDER BY kind)
      FROM app_private.legal_documents WHERE audience='customer' AND retired_at IS NULL),'[]'::jsonb));
END;
$function$;
CREATE FUNCTION app_private.legal_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.legal_records; predecessor app_private.legal_documents;
  target_id uuid; operation text; expected_version bigint; payload jsonb; next_state text; document_id uuid;
  observed_time timestamptz; verified_time timestamptz; body text;
BEGIN
  own_session:=app_private.require_legal_runtime(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>24000
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR (p_command->>'id') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR (p_command->>'version') !~ '^[0-9]{1,10}$'
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal command';
  END IF;
  operation:=p_command->>'kind'; target_id:=(p_command->>'id')::uuid; expected_version:=(p_command->>'version')::bigint;
  IF operation NOT IN('save','approve','publish') OR expected_version NOT BETWEEN 0 AND 2147483644
    OR (operation='save' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ?& ARRAY['kind','id','version','fields'])))
    OR (operation<>'save' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','id','version']))) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal operation';
  END IF;
  SELECT * INTO target FROM app_private.legal_records WHERE id=target_id FOR UPDATE;
  IF target.id IS NULL THEN
    IF operation<>'save' OR expected_version<>0 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Legal version conflict'; END IF;
    IF (SELECT count(*) FROM app_private.legal_records)>=50 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Legal editor capacity reached'; END IF;
  ELSIF target.version<>expected_version THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Legal version conflict'; END IF;
  IF operation='approve' AND target.state IS DISTINCT FROM 'draft' OR operation='publish' AND target.state IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Invalid legal transition';
  END IF;
  payload:=CASE WHEN operation='save' THEN p_command->'fields' ELSE target.payload END;
  PERFORM app_private.validate_legal_payload(payload);
  IF operation IN('approve','publish') THEN
    SELECT * INTO predecessor FROM app_private.legal_documents WHERE audience='customer'
      AND kind=(payload->>'kind')::app_private.legal_kind AND retired_at IS NULL FOR UPDATE;
    IF predecessor.id IS DISTINCT FROM (payload->>'replacesDocumentId')::uuid
      OR (predecessor.id IS NOT NULL AND (NOT pg_catalog.isfinite(predecessor.effective_at) OR predecessor.effective_at>pg_catalog.statement_timestamp()))
      OR EXISTS(SELECT 1 FROM app_private.legal_documents WHERE audience='customer'
        AND kind=(payload->>'kind')::app_private.legal_kind AND version=payload->>'documentVersion') THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Legal predecessor or document version conflict';
    END IF;
  END IF;
  observed_time:=pg_catalog.clock_timestamp();
  SELECT verified_at INTO verified_time FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at<=observed_time AND verified_at>observed_time-interval '60 seconds';
  IF NOT FOUND OR p_factor IS DISTINCT FROM own_session.auth_factor_id
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh legal verification required';
  END IF;
  INSERT INTO app_private.legal_mfa_uses(challenge_id,actor_id,handle_digest,record_id,operation,expected_version)
    VALUES(p_challenge,p_actor,p_handle,target_id,operation,expected_version);
  document_id:=target.document_id;
  IF operation='publish' THEN
    -- Atomic replacement preserves old content, digest, policy references and acceptance history.
    IF predecessor.id IS NOT NULL THEN UPDATE app_private.legal_documents SET retired_at=observed_time WHERE id=predecessor.id; END IF;
    body:=app_private.legal_body(payload); document_id:=gen_random_uuid();
    INSERT INTO app_private.legal_documents(id,audience,kind,version,title,body,content_digest,effective_at,approved_reference,created_at)
      VALUES(document_id,'customer',(payload->>'kind')::app_private.legal_kind,payload->>'documentVersion',payload->>'title',body,
        pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(body,'UTF8')),'hex'),pg_catalog.statement_timestamp(),payload->>'reviewReference',pg_catalog.statement_timestamp());
  END IF;
  next_state:=CASE operation WHEN 'save' THEN 'draft' WHEN 'approve' THEN 'approved' ELSE 'published' END;
  INSERT INTO app_private.legal_records(id,version,state,payload,document_id) VALUES(target_id,expected_version+1,next_state,payload,document_id)
    ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,state=EXCLUDED.state,payload=EXCLUDED.payload,document_id=EXCLUDED.document_id;
  INSERT INTO app_private.legal_versions(id,version,state,payload,document_id) VALUES(target_id,expected_version+1,next_state,payload,document_id);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'legal.'||operation,target_id,'committed',pg_catalog.jsonb_build_object('version',expected_version+1,'audience','customer','destination',payload->>'kind'));
  RETURN pg_catalog.jsonb_build_object('state','committed','record',app_private.legal_projection(target_id));
END;
$function$;
CREATE FUNCTION app_private.legal_history_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$ BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Legal history is immutable'; END; $function$;
CREATE TRIGGER legal_versions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.legal_versions FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER legal_mfa_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.legal_mfa_uses FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER legal_documents_no_truncate BEFORE TRUNCATE ON app_private.legal_documents FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE FUNCTION app_private.guard_legal_challenge_replay()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  IF EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=NEW.challenge_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Legal verification already consumed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER staff_legal_challenge_replay BEFORE INSERT ON app_private.staff_mfa_verifications FOR EACH ROW EXECUTE FUNCTION app_private.guard_legal_challenge_replay();
CREATE TRIGGER media_legal_challenge_replay BEFORE INSERT ON app_private.media_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_legal_challenge_replay();
CREATE TRIGGER profile_legal_challenge_replay BEFORE INSERT ON app_private.profile_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_legal_challenge_replay();
CREATE TRIGGER plan_legal_challenge_replay BEFORE INSERT ON app_private.plan_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_legal_challenge_replay();
CREATE FUNCTION public.read_published_legal()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',id,'kind',kind,'version',version,'title',title,'body',body,
  'digest',content_digest,'effectiveAt',effective_at) ORDER BY kind),'[]'::jsonb)
FROM app_private.legal_documents WHERE audience='customer' AND retired_at IS NULL AND pg_catalog.isfinite(effective_at)
  AND effective_at<=pg_catalog.statement_timestamp() AND pg_catalog.isfinite(created_at)
  AND created_at<=pg_catalog.statement_timestamp() AND length(approved_reference)>0;
$function$;
REVOKE ALL ON FUNCTION public.read_published_legal() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.legal_document_retirement_guard(),app_private.require_legal_runtime(text,uuid,uuid),app_private.legal_body(jsonb),
  app_private.validate_legal_payload(jsonb),app_private.legal_projection(uuid),app_private.legal_list(text,uuid,uuid),
  app_private.legal_change(text,uuid,uuid,jsonb,uuid,uuid),app_private.legal_history_guard(),app_private.guard_legal_challenge_replay()
FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
