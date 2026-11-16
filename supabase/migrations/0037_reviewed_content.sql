-- Finite content portals after0036/grants0055 and role0056, followed by grants0057.
-- Authored 2026-11-11; NOT RUN. Original eight and existing domain contracts remain untouched.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.content_records (
  id uuid PRIMARY KEY, public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  portal text NOT NULL CHECK(portal IN('copy','links','services','courses','portfolio','testimonials')),
  version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483645),
  state text NOT NULL CHECK(state IN('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=30000),
  updated_at timestamptz NOT NULL CHECK(isfinite(updated_at)), UNIQUE(id,portal)
);
-- Reuse the existing replay ledger, not another MFA system. Original generic mutation APIs do not accept these policies.
ALTER TABLE app_private.staff_mfa_verifications ADD COLUMN content_command_digest text
  CHECK(content_command_digest IS NULL OR content_command_digest ~ '^[a-f0-9]{64}$');
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
SELECT 'content.'||kind,'security','directory','cofounder',true FROM unnest(ARRAY['save','approve','publish','withdraw','revert']) kind;
CREATE TABLE app_private.content_versions (
  id uuid NOT NULL REFERENCES app_private.content_records(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483645),
  state text NOT NULL CHECK(state IN('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL, recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)),
  command jsonb NOT NULL, challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  previous_publication integer, PRIMARY KEY(id,version)
);
CREATE TABLE app_private.content_publications (
  id uuid PRIMARY KEY, portal text NOT NULL, slug text NOT NULL, version integer NOT NULL,
  payload jsonb NOT NULL, published_at timestamptz NOT NULL CHECK(isfinite(published_at)),
  FOREIGN KEY(id,portal) REFERENCES app_private.content_records(id,portal) ON DELETE RESTRICT,
  FOREIGN KEY(id,version) REFERENCES app_private.content_versions(id,version) ON DELETE RESTRICT,
  UNIQUE(portal,slug)
);
ALTER TABLE app_private.content_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.content_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.content_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.content_records,app_private.content_versions,app_private.content_publications
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_content;
CREATE INDEX content_portal_directory ON app_private.content_records(portal,id);
CREATE TRIGGER content_versions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.content_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE FUNCTION app_private.require_content_runtime(p_handle text,p_actor uuid,p_session uuid,p_portal text,p_write boolean)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; section_value text;
BEGIN
  IF p_portal IS NULL OR p_portal NOT IN('copy','links','services','courses','portfolio','testimonials')
    OR current_setting('role') IS DISTINCT FROM 'stratum_content' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_content','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed content capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  section_value:=CASE p_portal WHEN 'courses' THEN 'courses' WHEN 'portfolio' THEN 'portfolio'
    WHEN 'testimonials' THEN 'faq_testimonials' ELSE 'site_content' END;
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR ((NOT p_write OR p.role='editor')
      AND EXISTS(SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section=section_value)))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current portal authority required'; END IF;
  RETURN own_session;
END;
$function$;
-- Exact field inventory and text/list bounds mirror the independent application contracts. No HTML renderer exists.
CREATE FUNCTION app_private.validate_content_payload(p_portal text,p_payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c jsonb; d jsonb; name text; value text; limit_value integer; expected_keys text[]; entry jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>30000
    OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>2 OR NOT(p_payload ?& ARRAY['content','reviewReference'])
    OR jsonb_typeof(p_payload->'reviewReference') IS DISTINCT FROM 'string'
    OR length(p_payload->>'reviewReference') NOT BETWEEN 1 AND 200 OR p_payload->>'reviewReference'<>btrim(p_payload->>'reviewReference')
    OR p_payload->>'reviewReference' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed content required'; END IF;
  c:=p_payload->'content'; d:=c->'details';
  IF jsonb_typeof(c) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(c))<>7
    OR NOT(c ?& ARRAY['portal','slug','title','summary','body','position','details']) OR c->>'portal' IS DISTINCT FROM p_portal
    OR jsonb_typeof(c->'portal') IS DISTINCT FROM 'string' OR p_portal NOT IN('copy','links','services','courses','portfolio','testimonials')
    OR jsonb_typeof(c->'slug') IS DISTINCT FROM 'string' OR length(c->>'slug')>80 OR c->>'slug' !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
    OR jsonb_typeof(c->'position') IS DISTINCT FROM 'number' OR c->>'position' !~ '^(0|[1-9][0-9]{0,2})$'
    OR jsonb_typeof(d) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed content fields required'; END IF;
  FOREACH name IN ARRAY ARRAY['title','summary','body'] LOOP
    value:=c->>name; limit_value:=CASE name WHEN 'title' THEN 160 WHEN 'summary' THEN 400 ELSE 4000 END;
    IF jsonb_typeof(c->name) IS DISTINCT FROM 'string' OR length(value) NOT BETWEEN 1 AND limit_value OR value<>btrim(value)
      OR (name<>'body' AND value ~ '[[:cntrl:]]') OR (name='body' AND replace(replace(value,chr(10),''),chr(9),'') ~ '[[:cntrl:]]') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded plain content text required'; END IF;
  END LOOP;
  expected_keys:=CASE p_portal WHEN 'copy' THEN ARRAY['key'] WHEN 'links' THEN ARRAY['purpose','url']
    WHEN 'services' THEN ARRAY['audience','whoFor','outcomes','action'] WHEN 'courses' THEN ARRAY['ageMin','ageMax','skill','mode','kitPolicy','outcomes']
    WHEN 'portfolio' THEN ARRAY['tags','limitations'] ELSE ARRAY['attribution','audience'] END;
  IF (SELECT count(*) FROM jsonb_object_keys(d))<>cardinality(expected_keys) OR NOT(d ?& expected_keys) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact portal detail inventory required'; END IF;
  IF p_portal='copy' AND (jsonb_typeof(d->'key') IS DISTINCT FROM 'string' OR d->>'key' NOT IN('home.hero','studio.intro','academy.intro')
      OR c->>'slug'<>replace(d->>'key','.','-'))
    OR p_portal='links' AND (jsonb_typeof(d->'purpose') IS DISTINCT FROM 'string' OR jsonb_typeof(d->'url') IS DISTINCT FROM 'string'
      OR length(d->>'url')>300 OR c->>'slug'<>d->>'purpose' OR NOT(
        d->>'purpose' IN('academy-book','workshop-book') AND d->>'url' ~ '^https://cal\.com/[a-zA-Z0-9_-]{1,80}/[a-zA-Z0-9_-]{1,80}$'
        OR d->>'purpose'='linkedin' AND d->>'url' ~ '^https://www\.linkedin\.com/company/[a-zA-Z0-9_-]{1,100}/$'
        OR d->>'purpose'='youtube' AND d->>'url' ~ '^https://www\.youtube\.com/(@[a-zA-Z0-9_.-]{1,100}|channel/UC[a-zA-Z0-9_-]{22})$')) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed reviewed copy/link destination required'; END IF;
  IF p_portal IN('services','testimonials') AND (jsonb_typeof(d->'audience') IS DISTINCT FROM 'string'
      OR d->>'audience' NOT IN('studio','academy') AND NOT(p_portal='testimonials' AND d->>'audience'='general'))
    OR p_portal='services' AND (jsonb_typeof(d->'action') IS DISTINCT FROM 'string' OR d->>'action' NOT IN('question','project','academy','workshop')) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed audience/action required'; END IF;
  IF p_portal='courses' THEN
    FOREACH name IN ARRAY ARRAY['ageMin','ageMax'] LOOP
      IF jsonb_typeof(d->name) IS DISTINCT FROM 'number' OR d->>name !~ '^(0|[1-9][0-9]{0,2})$' OR (d->>name)::integer>120 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded age guidance required'; END IF;
    END LOOP;
    IF (d->>'ageMin')::integer>(d->>'ageMax')::integer OR jsonb_typeof(d->'skill') IS DISTINCT FROM 'string'
      OR d->>'skill' NOT IN('beginner','intermediate','advanced') OR jsonb_typeof(d->'mode') IS DISTINCT FROM 'string'
      OR d->>'mode' NOT IN('online','in_person','hybrid') OR jsonb_typeof(d->'kitPolicy') IS DISTINCT FROM 'string'
      OR d->>'kitPolicy' NOT IN('bring_own','separately_paid_sourcing') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed course guidance/kit policy required'; END IF;
  END IF;
  IF p_portal IN('services','courses','portfolio') THEN
    name:=CASE WHEN p_portal='portfolio' THEN 'tags' ELSE 'outcomes' END;
    IF jsonb_typeof(d->name) IS DISTINCT FROM 'array' OR jsonb_array_length(d->name)>12
      OR p_portal<>'portfolio' AND jsonb_array_length(d->name)<1 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded text list required'; END IF;
    FOR entry IN SELECT item FROM jsonb_array_elements(d->name) item LOOP
      value:=entry #>> '{}';
      IF jsonb_typeof(entry) IS DISTINCT FROM 'string' OR length(value) NOT BETWEEN 1 AND 240 OR value<>btrim(value) OR value ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Plain text list required'; END IF;
    END LOOP;
    IF (SELECT count(*) FROM jsonb_array_elements(d->name))<>(SELECT count(DISTINCT item) FROM jsonb_array_elements(d->name) item) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unique list items required'; END IF;
  END IF;
  IF p_portal IN('services','portfolio','testimonials') THEN
    name:=CASE p_portal WHEN 'services' THEN 'whoFor' WHEN 'portfolio' THEN 'limitations' ELSE 'attribution' END;
    value:=d->>name; limit_value:=CASE p_portal WHEN 'services' THEN 400 WHEN 'portfolio' THEN 800 ELSE 160 END;
    IF jsonb_typeof(d->name) IS DISTINCT FROM 'string' OR length(value) NOT BETWEEN 1 AND limit_value OR value<>btrim(value) OR value ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed bounded detail text required'; END IF;
  END IF;
END;
$function$;
CREATE FUNCTION app_private.content_projection(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',id,'version',version,'state',state,'fields',payload,
    'published',EXISTS(SELECT 1 FROM app_private.content_publications p WHERE p.id=p_id)) FROM app_private.content_records WHERE id=p_id;
$function$;
-- Thirty-visible/31-candidate directory pages; ten-visible/11-candidate retained-version pages.
CREATE FUNCTION app_private.content_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE portal_value text; kind text; own_id uuid; cursor_id uuid; cursor_version integer;
  target app_private.content_records; source app_private.content_versions; entries jsonb; more boolean; next_id uuid; next_version integer; reply jsonb;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>1024
    OR jsonb_typeof(p_command->'portal') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact portal read required'; END IF;
  portal_value:=p_command->>'portal'; kind:=p_command->>'kind';
  PERFORM app_private.require_content_runtime(p_handle,p_actor,p_session,portal_value,false);
  IF kind='list' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=3 AND p_command ? 'afterId'
    AND jsonb_typeof(p_command->'afterId') IN('null','string') THEN
    cursor_id:=(p_command->>'afterId')::uuid;
    IF cursor_id IS NOT NULL AND p_command->>'afterId' IS DISTINCT FROM cursor_id::text THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical content cursor required'; END IF;
    IF cursor_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.content_records WHERE id=cursor_id AND portal=portal_value) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-portal cursor required'; END IF;
    WITH candidates AS (SELECT id FROM app_private.content_records WHERE portal=portal_value AND (cursor_id IS NULL OR id>cursor_id) ORDER BY id LIMIT 31),
      visible AS (SELECT id FROM candidates ORDER BY id LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(app_private.content_projection(id) ORDER BY id) FROM visible),'[]'::jsonb),
      (SELECT count(*)>30 FROM candidates),(SELECT id FROM visible ORDER BY id DESC LIMIT 1) INTO entries,more,next_id;
    reply:=jsonb_build_object('state','listed','portal',portal_value,'records',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
  ELSIF kind IN('record','history','version') AND jsonb_typeof(p_command->'id')='string'
    AND (SELECT count(*) FROM jsonb_object_keys(p_command))=(CASE WHEN kind='record' THEN 3 ELSE 4 END)
    AND (kind='record' OR kind='history' AND p_command ? 'beforeVersion' AND jsonb_typeof(p_command->'beforeVersion') IN('null','number')
      OR kind='version' AND p_command ? 'version' AND jsonb_typeof(p_command->'version')='number') THEN
    own_id:=(p_command->>'id')::uuid;
    IF p_command->>'id' IS DISTINCT FROM own_id::text
      OR kind='history' AND p_command->'beforeVersion'<>'null'::jsonb AND p_command->>'beforeVersion' !~ '^[1-9][0-9]{0,9}$'
      OR kind='version' AND p_command->>'version' !~ '^[1-9][0-9]{0,9}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical retained content read required'; END IF;
    SELECT * INTO target FROM app_private.content_records WHERE id=own_id AND portal=portal_value FOR UPDATE;
    IF kind='record' THEN reply:=jsonb_build_object('state','record','record',app_private.content_projection(target.id));
    ELSE
      cursor_version:=CASE WHEN kind='history' THEN (p_command->>'beforeVersion')::integer ELSE (p_command->>'version')::integer END;
      IF target.id IS NULL OR cursor_version IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.content_versions WHERE id=own_id AND version=cursor_version) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-record retained cursor required'; END IF;
      IF kind='history' THEN
        WITH candidates AS (SELECT v FROM app_private.content_versions v WHERE id=own_id AND (cursor_version IS NULL OR version<cursor_version) ORDER BY version DESC LIMIT 11),
          visible AS (SELECT v FROM candidates ORDER BY (v).version DESC LIMIT 10)
        SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('version',(v).version,'state',(v).state,'fields',(v).payload,'recordedAt',(v).recorded_at) ORDER BY (v).version DESC) FROM visible),'[]'::jsonb),
          (SELECT count(*)>10 FROM candidates),(SELECT (v).version FROM visible ORDER BY (v).version LIMIT 1) INTO entries,more,next_version;
        reply:=jsonb_build_object('state','history','record',app_private.content_projection(own_id),'entries',entries,'nextVersion',CASE WHEN more THEN next_version ELSE NULL END);
      ELSE
        SELECT * INTO source FROM app_private.content_versions WHERE id=own_id AND version=cursor_version;
        IF source.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained source required'; END IF;
        reply:=jsonb_build_object('state','version','record',app_private.content_projection(own_id),'entry',
          jsonb_build_object('version',source.version,'state',source.state,'fields',source.payload,'recordedAt',source.recorded_at));
      END IF;
    END IF;
  ELSE RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported content read'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.content_records WHERE portal=portal_value AND updated_at>clock_timestamp())
    OR EXISTS(SELECT 1 FROM app_private.content_versions v JOIN app_private.content_records r ON r.id=v.id WHERE r.portal=portal_value AND v.recorded_at>clock_timestamp())
    OR octet_length(reply::text)>1048576 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Content clock/read bound unavailable'; END IF;
  PERFORM app_private.require_content_runtime(p_handle,p_actor,p_session,portal_value,false);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.content_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.content_records; source app_private.content_versions;
  own_id uuid; portal_value text; operation text; expected integer; payload_value jsonb; next_state text;
  observed timestamptz; verified timestamptz; publication_version integer; reply jsonb;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>32000
    OR jsonb_typeof(p_command->'portal') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
    OR p_command->>'kind' NOT IN('save','approve','publish','withdraw','revert') OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR p_command->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^(0|[1-9][0-9]{0,9})$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact content command required'; END IF;
  portal_value:=p_command->>'portal'; operation:=p_command->>'kind'; expected:=(p_command->>'version')::integer; own_id:=(p_command->>'id')::uuid;
  own_session:=app_private.require_content_runtime(p_handle,p_actor,p_session,portal_value,true);
  IF expected NOT BETWEEN 0 AND 2147483644 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE operation WHEN 'save' THEN 5 WHEN 'revert' THEN 6 ELSE 4 END)
    OR NOT(p_command ?& ARRAY['kind','portal','id','version']) OR operation='save' AND NOT(p_command ? 'fields')
    OR operation='revert' AND (NOT(p_command ?& ARRAY['sourceVersion','reviewReference']) OR jsonb_typeof(p_command->'sourceVersion') IS DISTINCT FROM 'number'
      OR p_command->>'sourceVersion' !~ '^[1-9][0-9]{0,9}$' OR (p_command->>'sourceVersion')::integer>=expected) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed content operation required'; END IF;
  SELECT * INTO target FROM app_private.content_records WHERE id=own_id FOR UPDATE;
  IF target.id IS NULL THEN
    IF operation<>'save' OR expected<>0 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Initial content draft required'; END IF;
    IF (SELECT count(*) FROM app_private.content_records WHERE portal=portal_value)>=100 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Portal catalogue bound reached'; END IF;
  ELSIF target.portal<>portal_value OR target.version<>expected THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Content portal/version conflict'; END IF;
  SELECT version INTO publication_version FROM app_private.content_publications WHERE id=own_id;
  IF operation='approve' AND target.state IS DISTINCT FROM 'draft' OR operation='publish' AND target.state IS DISTINCT FROM 'approved'
    OR operation='withdraw' AND publication_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Invalid content transition'; END IF;
  IF operation='revert' THEN
    SELECT * INTO source FROM app_private.content_versions WHERE id=own_id AND version=(p_command->>'sourceVersion')::integer;
    IF source.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Earlier retained source required'; END IF;
    payload_value:=source.payload||jsonb_build_object('reviewReference',p_command->'reviewReference');
  ELSE payload_value:=CASE WHEN operation='save' THEN p_command->'fields' ELSE target.payload END; END IF;
  PERFORM app_private.validate_content_payload(portal_value,payload_value);
  IF operation IN('save','revert') AND EXISTS(SELECT 1 FROM app_private.content_versions WHERE id=own_id AND payload->>'reviewReference'=payload_value->>'reviewReference') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='New genuine content review reference required'; END IF;
  IF publication_version IS NOT NULL AND EXISTS(SELECT 1 FROM app_private.content_publications WHERE id=own_id AND slug<>payload_value->'content'->>'slug') THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Withdraw before changing published slug'; END IF;
  observed:=clock_timestamp();
  IF target.updated_at>observed OR source.recorded_at>observed THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Content evidence clock unavailable'; END IF;
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own exact content verification required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,content_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'content.'||operation,own_id::text,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  next_state:=CASE operation WHEN 'save' THEN 'draft' WHEN 'revert' THEN 'draft' WHEN 'approve' THEN 'approved' WHEN 'publish' THEN 'published' ELSE 'withdrawn' END;
  IF target.id IS NULL THEN INSERT INTO app_private.content_records(id,portal,version,state,payload,updated_at) VALUES(own_id,portal_value,1,next_state,payload_value,observed);
  ELSE UPDATE app_private.content_records SET version=expected+1,state=next_state,payload=payload_value,updated_at=observed WHERE id=own_id; END IF;
  INSERT INTO app_private.content_versions(id,version,state,payload,recorded_at,command,challenge_id,previous_publication)
    VALUES(own_id,expected+1,next_state,payload_value,observed,p_command,p_challenge,publication_version);
  IF operation='publish' THEN
    INSERT INTO app_private.content_publications(id,portal,slug,version,payload,published_at) VALUES(own_id,portal_value,payload_value->'content'->>'slug',expected+1,payload_value,observed)
      ON CONFLICT(id) DO UPDATE SET slug=EXCLUDED.slug,version=EXCLUDED.version,payload=EXCLUDED.payload,published_at=EXCLUDED.published_at;
  ELSIF operation='withdraw' THEN DELETE FROM app_private.content_publications WHERE id=own_id; END IF;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'content.'||operation,own_id,'committed',jsonb_build_object('version',expected+1,'portal',portal_value));
  PERFORM app_private.require_content_runtime(p_handle,p_actor,p_session,portal_value,true);
  IF verified<=clock_timestamp()-interval '60 seconds' OR verified>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Content verification expired'; END IF;
  reply:=jsonb_build_object('state','committed','operation',operation,'record',app_private.content_projection(own_id));
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.guard_content_record()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP='DELETE' OR current_setting('role') IS DISTINCT FROM 'stratum_content' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Content retained'; END IF;
  PERFORM app_private.validate_content_payload(NEW.portal,NEW.payload);
  IF NEW.updated_at>clock_timestamp() OR TG_OP='INSERT' AND (NEW.version<>1 OR NEW.state<>'draft') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Initial draft/clock required'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id<>OLD.id OR NEW.public_id<>OLD.public_id OR NEW.portal<>OLD.portal OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Consecutive content identity/history required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER content_current_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.content_records FOR EACH ROW EXECUTE FUNCTION app_private.guard_content_record();
CREATE TRIGGER content_current_no_truncate BEFORE TRUNCATE ON app_private.content_records FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
-- Commit checks the actual row, command, current authority, fresh replay evidence and preserved/publication result.
CREATE FUNCTION app_private.guard_content_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE v app_private.content_versions; target app_private.content_records; previous app_private.content_versions; source app_private.content_versions;
  proof app_private.staff_mfa_verifications; pub app_private.content_publications; op text; expected_payload jsonb;
BEGIN
  SELECT * INTO target FROM app_private.content_records WHERE id=NEW.id;
  SELECT * INTO v FROM app_private.content_versions WHERE id=NEW.id AND version=NEW.version;
  IF v.id IS NULL OR target.version<>v.version OR target.state<>v.state OR target.payload<>v.payload OR target.updated_at<>v.recorded_at
    OR v.recorded_at>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Final content/history mismatch'; END IF;
  op:=v.command->>'kind';
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=v.challenge_id;
  IF proof.content_command_digest IS DISTINCT FROM encode(sha256(convert_to(v.command::text,'UTF8')),'hex')
    OR proof.operation IS DISTINCT FROM 'content.'||op OR proof.target_key IS DISTINCT FROM v.id::text
    OR proof.verified_at>v.recorded_at OR proof.verified_at<=clock_timestamp()-interval '60 seconds'
    OR v.command->>'portal' IS DISTINCT FROM target.portal OR (v.command->>'version')::integer<>v.version-1
    OR v.command->>'id' IS DISTINCT FROM v.id::text THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact content replay/command required'; END IF;
  PERFORM app_private.require_content_runtime(proof.session_digest,proof.user_id,proof.auth_session_id,target.portal,true);
  IF v.version>1 THEN
    SELECT * INTO previous FROM app_private.content_versions WHERE id=v.id AND version=v.version-1;
    IF previous.id IS NULL OR previous.recorded_at>v.recorded_at OR op='approve' AND previous.state<>'draft' OR op='publish' AND previous.state<>'approved' THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained prior transition required'; END IF;
  ELSIF op<>'save' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='First content save required'; END IF;
  IF op='revert' THEN
    SELECT * INTO source FROM app_private.content_versions WHERE id=v.id AND version=(v.command->>'sourceVersion')::integer AND version<v.version-1;
    IF source.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Earlier content-only source required'; END IF;
    expected_payload:=source.payload||jsonb_build_object('reviewReference',v.command->'reviewReference');
  ELSE expected_payload:=CASE WHEN op='save' THEN v.command->'fields' ELSE previous.payload END; END IF;
  IF v.payload IS DISTINCT FROM expected_payload OR v.state IS DISTINCT FROM (CASE op WHEN 'save' THEN 'draft' WHEN 'revert' THEN 'draft' WHEN 'approve' THEN 'approved' WHEN 'publish' THEN 'published' WHEN 'withdraw' THEN 'withdrawn' END) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact resulting content required'; END IF;
  SELECT * INTO pub FROM app_private.content_publications WHERE id=v.id;
  IF op='publish' AND (pub.id IS NULL OR pub.version<>v.version OR pub.payload<>v.payload OR pub.published_at<>v.recorded_at)
    OR op='withdraw' AND (pub.id IS NOT NULL OR v.previous_publication IS NULL)
    OR op IN('save','approve','revert') AND pub.version IS DISTINCT FROM v.previous_publication THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Final publication preservation required'; END IF;
  IF pub.id IS NOT NULL AND (pub.portal<>target.portal OR pub.slug<>pub.payload->'content'->>'slug'
    OR NOT EXISTS(SELECT 1 FROM app_private.content_versions WHERE id=pub.id AND version=pub.version AND state='published' AND payload=pub.payload AND recorded_at=pub.published_at)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact approved public snapshot required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE CONSTRAINT TRIGGER content_record_commit AFTER INSERT OR UPDATE ON app_private.content_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.guard_content_commit();
CREATE CONSTRAINT TRIGGER content_history_commit AFTER INSERT ON app_private.content_versions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.guard_content_commit();
CREATE FUNCTION app_private.guard_content_publication()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_content' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Content publication capability required'; END IF;
  IF TG_OP='DELETE' THEN
    IF NOT EXISTS(SELECT 1 FROM app_private.content_records r JOIN app_private.content_versions v ON v.id=r.id AND v.version=r.version
      JOIN app_private.staff_mfa_verifications proof ON proof.challenge_id=v.challenge_id
      WHERE r.id=OLD.id AND r.state='withdrawn' AND v.state='withdrawn' AND v.command->>'kind'='withdraw'
        AND v.previous_publication=OLD.version AND v.version>OLD.version
        AND proof.operation='content.withdraw' AND proof.target_key=r.id::text
        AND proof.content_command_digest=encode(sha256(convert_to(v.command::text,'UTF8')),'hex')
        AND proof.verified_at<=clock_timestamp() AND proof.verified_at>clock_timestamp()-interval '60 seconds') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact current withdrawal required'; END IF;
    RETURN OLD;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM app_private.content_versions v JOIN app_private.content_records r ON r.id=v.id
    WHERE v.id=NEW.id AND v.version=NEW.version AND v.state='published' AND v.payload=NEW.payload AND v.recorded_at=NEW.published_at
      AND r.portal=NEW.portal AND r.version=NEW.version AND r.state='published' AND NEW.slug=NEW.payload->'content'->>'slug') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Stored approved publication required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER content_publication_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.content_publications FOR EACH ROW EXECUTE FUNCTION app_private.guard_content_publication();
CREATE TRIGGER content_publication_no_truncate BEFORE TRUNCATE ON app_private.content_publications FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
-- Extend the existing queue's finite tags. No second cache/outbox or generalized enqueue API.
ALTER TABLE app_private.public_cache_invalidations DROP CONSTRAINT public_cache_invalidations_tags_check;
ALTER TABLE app_private.public_cache_invalidations ADD CONSTRAINT public_cache_invalidations_tags_check
  CHECK(tags=ARRAY['faqs']::text[] OR tags=ARRAY['plans']::text[] OR tags=ARRAY['settings']::text[] OR tags=ARRAY['team']::text[] OR tags=ARRAY['courses']::text[] OR tags=ARRAY['portfolio']::text[]);
CREATE FUNCTION app_private.enqueue_content_cache()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE portal_value text; tag_value text; previous jsonb; resulting jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  portal_value:=CASE WHEN TG_OP='DELETE' THEN OLD.portal ELSE NEW.portal END;
  tag_value:=CASE portal_value WHEN 'courses' THEN 'courses' WHEN 'portfolio' THEN 'portfolio' WHEN 'testimonials' THEN 'faqs' ELSE 'settings' END;
  IF (SELECT count(*) FROM app_private.public_cache_invalidations WHERE state NOT IN('invalidation_requested','exhausted'))>=10000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Pending invalidation capacity reached'; END IF;
  previous:=CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  resulting:=CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  INSERT INTO app_private.public_cache_invalidations(tags,source_digest,created_at) VALUES(ARRAY[tag_value],
    encode(sha256(convert_to(jsonb_build_object('table','content_publications','operation',TG_OP,'transaction',txid_current(),'before',previous,'after',resulting)::text,'UTF8')),'hex'),clock_timestamp());
  RETURN NULL;
END;
$function$;
CREATE TRIGGER content_cache_enqueue AFTER INSERT OR UPDATE OR DELETE ON app_private.content_publications FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_content_cache();
CREATE FUNCTION public.read_published_content(p_portal text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb;
BEGIN
  IF p_portal IS NULL OR p_portal NOT IN('copy','links','services','courses','portfolio','testimonials') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed public portal required'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('publicId',r.public_id,'version',p.version,'fields',p.payload->'content') ORDER BY (p.payload->'content'->>'position')::integer,r.public_id),'[]'::jsonb)
    INTO reply FROM app_private.content_publications p JOIN app_private.content_records r ON r.id=p.id WHERE p.portal=p_portal;
  IF octet_length(reply::text)>4000000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Published portal exceeds bound'; END IF;
  RETURN reply;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_content_runtime(text,uuid,uuid,text,boolean),app_private.validate_content_payload(text,jsonb),app_private.content_projection(uuid),
  app_private.content_read(text,uuid,uuid,jsonb),app_private.content_change(text,uuid,uuid,jsonb,uuid,uuid),app_private.guard_content_record(),app_private.guard_content_commit(),
  app_private.guard_content_publication(),app_private.enqueue_content_cache(),public.read_published_content(text)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_content;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
