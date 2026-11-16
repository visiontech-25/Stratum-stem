-- Forward-only own-profile/team publication, 2026-11-10. Authored, NOT VERIFIED/NOT RUN.
-- Requires original eight, the media branch (0008/0009 permissions and migration 0008),
-- and permissions/0010_profile_role.sql. Never rerun owner bootstrap.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.profile_public_hosts (
  hostname text NOT NULL CHECK (hostname ~ '^[a-z0-9][a-z0-9.-]*[a-z0-9]$' AND length(hostname)<=253),
  kind text NOT NULL CHECK (kind IN ('image','professional')),
  review_reference text NOT NULL CHECK (length(review_reference) BETWEEN 1 AND 200),
  PRIMARY KEY(hostname,kind)
);
CREATE TABLE app_private.profile_publication_states (
  public_id uuid PRIMARY KEY REFERENCES app_private.profiles(public_profile_id) ON DELETE RESTRICT,
  profile_version bigint NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','approved','published','withdrawn')),
  position integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 999),
  review_reference text,
  CHECK (state NOT IN ('approved','published') OR (review_reference IS NOT NULL AND length(pg_catalog.btrim(review_reference)) BETWEEN 1 AND 200))
);
CREATE TABLE app_private.profile_publications (
  public_id uuid PRIMARY KEY REFERENCES app_private.profiles(public_profile_id) ON DELETE RESTRICT,
  profile_version bigint NOT NULL,
  payload jsonb NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 999)
);
CREATE TABLE app_private.profile_publication_history (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  public_id uuid NOT NULL REFERENCES app_private.profiles(public_profile_id) ON DELETE RESTRICT,
  profile_version bigint NOT NULL,
  operation text NOT NULL CHECK (operation IN ('save_own','withdraw_own','approve','publish','withdraw')),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE TABLE app_private.profile_mfa_uses (
  challenge_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  handle_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  public_id uuid NOT NULL,
  operation text NOT NULL,
  profile_version bigint NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE app_private.profile_public_hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.profile_publication_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.profile_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.profile_publication_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.profile_mfa_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.profile_public_hosts,app_private.profile_publication_states,
  app_private.profile_publications,app_private.profile_publication_history,app_private.profile_mfa_uses
  FROM PUBLIC,anon,authenticated,service_role,stratum_profiles,stratum_admin;

CREATE FUNCTION app_private.require_profile_runtime(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  IF pg_catalog.current_setting('role')<>'stratum_profiles' OR session_user=current_user
    OR NOT pg_catalog.pg_has_role(session_user,'stratum_profiles','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Profile runtime unavailable';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  RETURN app_private.require_live_staff_session(p_handle,p_actor,p_session);
END;
$function$;
CREATE FUNCTION app_private.require_team_editor(p_actor uuid,p_write boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR ((NOT p_write OR p.role='editor')
      AND EXISTS(SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section='team_page')))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Team operation not permitted';
  END IF;
END;
$function$;
CREATE FUNCTION app_private.profile_projection(p_public_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
  SELECT pg_catalog.jsonb_build_object('publicId',p.public_profile_id,'version',p.version,
    'fields',pg_catalog.jsonb_build_object('fullName',p.full_name,'title',p.display_title,'bio',p.bio,
      'photoUrl',p.photo_url,'skills',p.skills,'links',COALESCE(p.links->'public','[]'::jsonb),'optIn',p.show_on_team_page),
    'state',CASE WHEN s.profile_version=p.version THEN s.state ELSE 'draft' END,
    'editorial',pg_catalog.jsonb_build_object('position',CASE WHEN s.profile_version=p.version THEN s.position ELSE 0 END,
      'reviewReference',CASE WHEN s.profile_version=p.version THEN s.review_reference ELSE NULL END),
    'published',EXISTS(SELECT 1 FROM app_private.profile_publications x
      WHERE x.public_id=p.public_profile_id AND x.profile_version=p.version AND p.show_on_team_page AND p.is_active))
  FROM app_private.profiles p LEFT JOIN app_private.profile_publication_states s ON s.public_id=p.public_profile_id
  WHERE p.public_profile_id=p_public_id;
$function$;
CREATE FUNCTION app_private.validate_public_profile(p_fields jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE link jsonb; skill jsonb; photo text; hostname text;
BEGIN
  IF p_fields IS NULL OR jsonb_typeof(p_fields)<>'object' OR octet_length(p_fields::text)>16000
    OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_fields))<>7
    OR NOT(p_fields ?& ARRAY['fullName','title','bio','photoUrl','skills','links','optIn'])
    OR jsonb_typeof(p_fields->'fullName')<>'string' OR jsonb_typeof(p_fields->'title')<>'string'
    OR jsonb_typeof(p_fields->'bio')<>'string' OR jsonb_typeof(p_fields->'photoUrl') NOT IN ('string','null')
    OR jsonb_typeof(p_fields->'skills')<>'array' OR jsonb_typeof(p_fields->'links')<>'array'
    OR jsonb_typeof(p_fields->'optIn')<>'boolean'
    OR length(pg_catalog.btrim(p_fields->>'fullName')) NOT BETWEEN 1 AND 120
    OR length(p_fields->>'title')>120 OR length(p_fields->>'bio')>2000
    OR jsonb_array_length(p_fields->'skills')>20 OR jsonb_array_length(p_fields->'links')>10 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid own public profile';
  END IF;
  FOR skill IN SELECT value FROM pg_catalog.jsonb_array_elements(p_fields->'skills') LOOP
    IF jsonb_typeof(skill)<>'string' OR length(pg_catalog.btrim(skill#>>'{}')) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid profile skills';
    END IF;
  END LOOP;
  photo:=p_fields->>'photoUrl';
  IF photo IS NOT NULL THEN
    hostname:=substring(photo FROM '^https://([^/:?#]+)');
    IF length(photo)>2048 OR photo ~ '[[:space:][:cntrl:]\\#]' OR photo ~* '(token|secret|password|signature|credential|key|auth)='
      OR photo !~* '^https://[a-z0-9.-]+/[^?#]*[.](jpg|jpeg|png|webp|gif|avif)([?][^#]*)?$'
      OR NOT EXISTS(SELECT 1 FROM app_private.profile_public_hosts h WHERE h.kind='image' AND h.hostname=validate_public_profile.hostname) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid reviewed profile photo';
    END IF;
  END IF;
  FOR link IN SELECT value FROM pg_catalog.jsonb_array_elements(p_fields->'links') LOOP
    IF jsonb_typeof(link)<>'object' OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(link))<>2
      OR NOT(link ?& ARRAY['label','url']) OR jsonb_typeof(link->'label')<>'string' OR jsonb_typeof(link->'url')<>'string'
      OR length(pg_catalog.btrim(link->>'label')) NOT BETWEEN 1 AND 60 OR length(link->>'url')>2048
      OR (link->>'url') !~ '^https://[a-z0-9.-]+/[^?#]*$' OR (link->>'url') ~ '[[:space:][:cntrl:]\\]'
      OR NOT EXISTS(SELECT 1 FROM app_private.profile_public_hosts h WHERE h.kind='professional'
        AND h.hostname=substring(link->>'url' FROM '^https://([^/:?#]+)')) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid reviewed professional link';
    END IF;
  END LOOP;
END;
$function$;
CREATE FUNCTION app_private.profile_read_own(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE public_id uuid;
BEGIN
  PERFORM app_private.require_profile_runtime(p_handle,p_actor,p_session);
  SELECT public_profile_id INTO public_id FROM app_private.profiles WHERE id=p_actor;
  RETURN pg_catalog.jsonb_build_object('state','own','profile',app_private.profile_projection(public_id));
END;
$function$;
CREATE FUNCTION app_private.profile_read_team(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM app_private.require_profile_runtime(p_handle,p_actor,p_session);
  PERFORM app_private.require_team_editor(p_actor,false);
  RETURN pg_catalog.jsonb_build_object('state','team',
    'truncated',(SELECT count(*)>500 FROM app_private.profiles WHERE is_active AND show_on_team_page),
    'profiles',COALESCE((SELECT pg_catalog.jsonb_agg(
    app_private.profile_projection(public_profile_id) ORDER BY public_profile_id)
    FROM (SELECT public_profile_id FROM app_private.profiles WHERE is_active AND show_on_team_page ORDER BY public_profile_id LIMIT 500) p),'[]'::jsonb));
END;
$function$;
CREATE FUNCTION app_private.profile_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.profiles; operation text;
  expected_version bigint; fields jsonb; verified_time timestamptz; observed_time timestamptz;
BEGIN
  own_session:=app_private.require_profile_runtime(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command)<>'object' OR octet_length(p_command::text)>18000 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid profile command';
  END IF;
  operation:=p_command->>'kind';
  IF operation IS NULL OR operation NOT IN ('save_own','withdraw_own','approve','publish','withdraw')
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR (p_command->>'version') !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid profile operation';
  END IF;
  expected_version:=(p_command->>'version')::bigint;
  IF expected_version NOT BETWEEN 1 AND 2147483644 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid profile version';
  END IF;
  IF operation IN ('save_own','withdraw_own') THEN
    IF (operation='save_own' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','version','fields'])))
      OR (operation='withdraw_own' AND ((SELECT count(*) FROM jsonb_object_keys(p_command))<>2 OR NOT(p_command ?& ARRAY['kind','version']))) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unexpected own profile fields';
    END IF;
    SELECT * INTO target FROM app_private.profiles WHERE id=p_actor FOR UPDATE;
  ELSE
    PERFORM app_private.require_team_editor(p_actor,true);
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>5 OR NOT(p_command ?& ARRAY['kind','version','publicId','position','reviewReference'])
      OR jsonb_typeof(p_command->'publicId') IS DISTINCT FROM 'string'
      OR (p_command->>'publicId') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      OR jsonb_typeof(p_command->'position') IS DISTINCT FROM 'number' OR (p_command->>'position') !~ '^[0-9]{1,3}$'
      OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string'
      OR length(pg_catalog.btrim(p_command->>'reviewReference')) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid team operation';
    END IF;
    SELECT * INTO target FROM app_private.profiles WHERE public_profile_id=(p_command->>'publicId')::uuid FOR UPDATE;
    IF NOT target.is_active OR NOT target.show_on_team_page THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Individual opt-in is required';
    END IF;
  END IF;
  IF target.id IS NULL OR target.version<>expected_version THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Profile version conflict';
  END IF;
  observed_time:=pg_catalog.clock_timestamp();
  SELECT verified_at INTO verified_time FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge
    AND factor_id=p_factor AND verified_at<=observed_time AND verified_at>observed_time-interval '60 seconds';
  IF NOT FOUND OR p_factor IS DISTINCT FROM own_session.auth_factor_id
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh exact profile verification required';
  END IF;
  INSERT INTO app_private.profile_mfa_uses(challenge_id,actor_id,handle_digest,public_id,operation,profile_version)
    VALUES(p_challenge,p_actor,p_handle,target.public_profile_id,operation,expected_version);
  IF operation='save_own' THEN
    fields:=p_command->'fields'; PERFORM app_private.validate_public_profile(fields);
    UPDATE app_private.profiles SET full_name=fields->>'fullName',display_title=fields->>'title',bio=fields->>'bio',
      photo_url=fields->>'photoUrl',skills=ARRAY(SELECT jsonb_array_elements_text(fields->'skills')),
      links=pg_catalog.jsonb_set(links,'{public}',fields->'links',true),show_on_team_page=(fields->>'optIn')::boolean,
      version=version+1,updated_at=observed_time WHERE id=p_actor;
    DELETE FROM app_private.profile_publications WHERE public_id=target.public_profile_id;
    INSERT INTO app_private.profile_publication_states(public_id,profile_version,state)
      VALUES(target.public_profile_id,expected_version+1,'draft') ON CONFLICT(public_id) DO UPDATE
      SET profile_version=EXCLUDED.profile_version,state='draft',review_reference=NULL;
  ELSIF operation='withdraw_own' THEN
    UPDATE app_private.profiles SET show_on_team_page=false,version=version+1,updated_at=observed_time WHERE id=p_actor;
    DELETE FROM app_private.profile_publications WHERE public_id=target.public_profile_id;
    INSERT INTO app_private.profile_publication_states(public_id,profile_version,state)
      VALUES(target.public_profile_id,expected_version+1,'withdrawn') ON CONFLICT(public_id) DO UPDATE
      SET profile_version=EXCLUDED.profile_version,state='withdrawn',review_reference=NULL;
  ELSE
    fields:=app_private.profile_projection(target.public_profile_id)->'fields';
    IF operation<>'withdraw' THEN PERFORM app_private.validate_public_profile(fields); END IF;
    IF operation='withdraw' AND NOT EXISTS(SELECT 1 FROM app_private.profile_publications WHERE public_id=target.public_profile_id) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='No published profile to withdraw';
    END IF;
    IF operation='publish' AND NOT EXISTS(SELECT 1 FROM app_private.profile_publication_states
      WHERE public_id=target.public_profile_id AND profile_version=expected_version AND state='approved'
        AND position=(p_command->>'position')::integer AND review_reference=p_command->>'reviewReference') THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Publish exact approved profile required';
    END IF;
    IF operation='approve' AND EXISTS(SELECT 1 FROM app_private.profile_publication_states
      WHERE public_id=target.public_profile_id AND profile_version=expected_version AND state IN ('approved','published')) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Profile is already approved';
    END IF;
    IF operation='publish' AND NOT EXISTS(SELECT 1 FROM app_private.profile_publications WHERE public_id=target.public_profile_id)
      AND (SELECT count(*) FROM app_private.profile_publications)>=500 THEN
      RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Public team projection capacity reached';
    END IF;
    UPDATE app_private.profiles SET version=version+1,updated_at=observed_time WHERE id=target.id;
    INSERT INTO app_private.profile_publication_states(public_id,profile_version,state,position,review_reference)
      VALUES(target.public_profile_id,expected_version+1,CASE operation WHEN 'withdraw' THEN 'withdrawn' WHEN 'approve' THEN 'approved' ELSE 'published' END,
        (p_command->>'position')::integer,p_command->>'reviewReference') ON CONFLICT(public_id) DO UPDATE
      SET profile_version=EXCLUDED.profile_version,state=EXCLUDED.state,position=EXCLUDED.position,review_reference=EXCLUDED.review_reference;
    IF operation='publish' THEN
      INSERT INTO app_private.profile_publications(public_id,profile_version,payload,position)
        VALUES(target.public_profile_id,expected_version+1,fields-'optIn',(p_command->>'position')::integer)
        ON CONFLICT(public_id) DO UPDATE SET profile_version=EXCLUDED.profile_version,payload=EXCLUDED.payload,position=EXCLUDED.position;
    ELSIF operation='withdraw' THEN
      DELETE FROM app_private.profile_publications WHERE public_id=target.public_profile_id;
    END IF;
  END IF;
  INSERT INTO app_private.profile_publication_history(public_id,profile_version,operation)
    VALUES(target.public_profile_id,expected_version+1,operation);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'profile.'||operation,target.public_profile_id,'committed',pg_catalog.jsonb_build_object('version',expected_version));
  RETURN pg_catalog.jsonb_build_object('state','committed','profile',app_private.profile_projection(target.public_profile_id));
END;
$function$;
CREATE FUNCTION app_private.profile_history_guard()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Profile evidence is retained'; END;
$function$;
CREATE TRIGGER profile_history_retained BEFORE UPDATE OR DELETE ON app_private.profile_publication_history
  FOR EACH ROW EXECUTE FUNCTION app_private.profile_history_guard();
CREATE TRIGGER profile_history_no_truncate BEFORE TRUNCATE ON app_private.profile_publication_history
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.profile_history_guard();
CREATE TRIGGER profile_mfa_retained BEFORE UPDATE OR DELETE ON app_private.profile_mfa_uses
  FOR EACH ROW EXECUTE FUNCTION app_private.profile_history_guard();
CREATE TRIGGER profile_mfa_no_truncate BEFORE TRUNCATE ON app_private.profile_mfa_uses
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.profile_history_guard();
CREATE FUNCTION app_private.guard_profile_challenge_replay()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  IF EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=NEW.challenge_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Profile verification already consumed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER staff_profile_challenge_replay BEFORE INSERT ON app_private.staff_mfa_verifications
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_profile_challenge_replay();
CREATE TRIGGER media_profile_challenge_replay BEFORE INSERT ON app_private.media_mfa_uses
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_profile_challenge_replay();
CREATE FUNCTION public.read_published_team()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('publicId',x.public_id,'fields',x.payload)
    ORDER BY x.position,x.public_id),'[]'::jsonb) FROM app_private.profile_publications x
    JOIN app_private.profiles p ON p.public_profile_id=x.public_id
    JOIN app_private.profile_publication_states s ON s.public_id=x.public_id
    WHERE p.is_active AND p.show_on_team_page AND p.version=x.profile_version
      AND s.state='published' AND s.profile_version=x.profile_version;
$function$;
REVOKE ALL ON FUNCTION public.read_published_team() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.require_profile_runtime(text,uuid,uuid),app_private.require_team_editor(uuid,boolean),
  app_private.profile_projection(uuid),app_private.validate_public_profile(jsonb),
  app_private.profile_read_own(text,uuid,uuid),app_private.profile_read_team(text,uuid,uuid),
  app_private.profile_change(text,uuid,uuid,jsonb,uuid,uuid),app_private.profile_history_guard(),
  app_private.guard_profile_challenge_replay() FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_profiles;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
