-- Forward-only media storage/authority extension, 2026-11-10. Authored, NOT VERIFIED/NOT RUN.
-- Prerequisites: original eight identity/owner/staff files and permissions/0008_media_role.sql.
-- No edits to their definitions/policies/catalog. No Auth/provider calls inside transactions.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

CREATE TABLE app_private.media_image_hosts (
  hostname text PRIMARY KEY CHECK (hostname ~ '^[a-z0-9][a-z0-9.-]*[a-z0-9]$' AND length(hostname) <= 253),
  review_reference text NOT NULL CHECK (length(review_reference) BETWEEN 1 AND 200)
);
-- Empty initially. Exact public image hosts require operator review alongside both apps' CSP.
CREATE TABLE app_private.media_records (
  id uuid PRIMARY KEY,
  portal text NOT NULL CHECK (portal IN ('images','youtube','vimeo','tiktok','instagram','facebook')),
  destination text NOT NULL CHECK (destination IN ('home.showcase','studio.media','academy.media','portfolio.media')),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 2147483646),
  state text NOT NULL CHECK (state IN ('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 6000),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE TABLE app_private.media_versions (
  record_id uuid NOT NULL REFERENCES app_private.media_records(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  state text NOT NULL CHECK (state IN ('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (record_id, version)
);
CREATE TABLE app_private.media_publications (
  record_id uuid PRIMARY KEY REFERENCES app_private.media_records(id) ON DELETE RESTRICT,
  portal text NOT NULL,
  destination text NOT NULL,
  version integer NOT NULL,
  payload jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE TABLE app_private.media_mfa_uses (
  challenge_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  auth_session_id uuid NOT NULL,
  handle_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  operation text NOT NULL CHECK (operation IN ('save','approve','publish','withdraw')),
  record_id uuid NOT NULL,
  expected_version integer NOT NULL,
  verified_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
ALTER TABLE app_private.media_image_hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.media_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.media_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.media_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.media_mfa_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.media_image_hosts, app_private.media_records, app_private.media_versions,
  app_private.media_publications, app_private.media_mfa_uses FROM PUBLIC, anon, authenticated, service_role, stratum_media, stratum_admin;

-- Original staff identity/owner helpers remain unchanged. Runtime role checks are independent.
CREATE FUNCTION app_private.require_media_runtime()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  IF pg_catalog.current_setting('role') <> 'stratum_media' OR session_user = current_user
    OR NOT pg_catalog.pg_has_role(session_user,'stratum_media','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Media runtime authority unavailable';
  END IF;
END;
$function$;

-- This separate policy is not an expansion of the seven-function staff-session dispatcher.
CREATE FUNCTION app_private.require_media_editor(p_actor uuid, p_destination text, p_write boolean)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE p app_private.profiles; section_name text;
BEGIN
  SELECT * INTO p FROM app_private.profiles WHERE id = p_actor AND is_active;
  section_name := CASE p_destination WHEN 'home.showcase' THEN 'site_content'
    WHEN 'studio.media' THEN 'site_content' WHEN 'academy.media' THEN 'courses'
    WHEN 'portfolio.media' THEN 'portfolio' END;
  IF NOT FOUND OR section_name IS NULL OR (p.membership_kind <> 'cofounder' AND
    ((p_write AND p.role <> 'editor') OR NOT EXISTS (
      SELECT 1 FROM app_private.member_permissions WHERE user_id = p_actor AND section = 'media')
      OR NOT EXISTS (SELECT 1 FROM app_private.member_permissions WHERE user_id = p_actor AND section = section_name))) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Media operation is not permitted';
  END IF;
END;
$function$;

CREATE FUNCTION app_private.validate_media_payload(p_portal text, p_payload jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE link text; image_host text;
BEGIN
  IF p_portal IS NULL OR p_portal NOT IN ('images','youtube','vimeo','tiktok','instagram','facebook')
    OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 6000
    OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(p_payload)) <> 7
    OR NOT (p_payload ?& ARRAY['destination','title','description','alt','url','position','reviewReference'])
    OR jsonb_typeof(p_payload->'destination') <> 'string' OR jsonb_typeof(p_payload->'title') <> 'string'
    OR jsonb_typeof(p_payload->'description') <> 'string' OR jsonb_typeof(p_payload->'alt') <> 'string'
    OR jsonb_typeof(p_payload->'url') <> 'string' OR jsonb_typeof(p_payload->'position') <> 'number'
    OR jsonb_typeof(p_payload->'reviewReference') <> 'string'
    OR length(pg_catalog.btrim(p_payload->>'reviewReference')) NOT BETWEEN 1 AND 200
    OR (p_payload->>'destination') NOT IN ('home.showcase','studio.media','academy.media','portfolio.media')
    OR length(pg_catalog.btrim(p_payload->>'title')) NOT BETWEEN 1 AND 160
    OR length(p_payload->>'description') > 1000 OR length(p_payload->>'alt') > 300
    OR (p_payload->>'position') !~ '^[0-9]{1,3}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid media record';
  END IF;
  link := p_payload->>'url';
  IF length(link) NOT BETWEEN 1 AND 2048 OR link ~ '[[:cntrl:][:space:]]'
    OR link ~ '[\\#]' OR link ~* '(token|secret|password|signature|credential|key|auth)=' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid media link';
  END IF;
  IF p_portal = 'youtube' AND link !~ '^https://www[.]youtube[.]com/watch[?]v=[A-Za-z0-9_-]{11}$'
    OR p_portal = 'vimeo' AND link !~ '^https://vimeo[.]com/[0-9]{1,20}(/[a-f0-9]{6,64})?$'
    OR p_portal = 'tiktok' AND link !~ '^https://www[.]tiktok[.]com/@[A-Za-z0-9_.]{1,64}/video/[0-9]{8,24}$'
    OR p_portal = 'instagram' AND link !~ '^https://www[.]instagram[.]com/(p|reel|tv)/[A-Za-z0-9_-]{5,64}/$'
    OR p_portal = 'facebook' AND link !~ '^https://www[.]facebook[.]com/(watch/[?]v=[0-9]{1,24}|reel/[0-9]{1,24}/?|[A-Za-z0-9._-]+/videos/[0-9]{1,24}/?)$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid provider link';
  END IF;
  IF p_portal = 'images' THEN
    image_host := substring(link FROM '^https://([^/:?#]+)');
    IF NOT EXISTS (SELECT 1 FROM app_private.media_image_hosts WHERE hostname = image_host)
      OR link !~* '^https://[a-z0-9.-]+/[^?#]*[.](jpg|jpeg|png|webp|gif|avif)([?][^#]*)?$'
      OR length(pg_catalog.btrim(p_payload->>'alt')) = 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid reviewed image link';
    END IF;
  END IF;
END;
$function$;

CREATE FUNCTION app_private.media_projection(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
  SELECT pg_catalog.jsonb_build_object('id', r.id, 'portal', r.portal, 'version', r.version,
    'state', r.state, 'record', r.payload, 'published', EXISTS (
      SELECT 1 FROM app_private.media_publications WHERE record_id = r.id))
  FROM app_private.media_records r WHERE r.id = p_id;
$function$;

CREATE FUNCTION app_private.media_list(p_handle text, p_actor uuid, p_auth_session uuid, p_portal text, p_destination text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  PERFORM app_private.require_media_runtime();
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest = p_handle FOR UPDATE;
  PERFORM app_private.require_live_staff_session(p_handle, p_actor, p_auth_session);
  PERFORM app_private.require_media_editor(p_actor, p_destination, false);
  IF p_portal IS NULL OR p_portal NOT IN ('images','youtube','vimeo','tiktok','instagram','facebook') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid media portal';
  END IF;
  RETURN pg_catalog.jsonb_build_object('state','listed','records', COALESCE((
    SELECT pg_catalog.jsonb_agg(app_private.media_projection(r.id) ORDER BY r.payload->>'position', r.id)
    FROM (SELECT * FROM app_private.media_records WHERE portal = p_portal AND destination = p_destination
      ORDER BY (payload->>'position')::integer, id LIMIT 100) r), '[]'::jsonb));
END;
$function$;

CREATE FUNCTION app_private.media_change(p_handle text, p_actor uuid, p_auth_session uuid,
  p_kind text, p_portal text, p_id uuid, p_version integer, p_payload jsonb, p_challenge uuid, p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE existing app_private.media_records; private_session app_private.staff_sessions;
  verified_time timestamptz; observed_time timestamptz; next_state text; next_payload jsonb;
BEGIN
  PERFORM app_private.require_media_runtime();
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest = p_handle FOR UPDATE;
  private_session := app_private.require_live_staff_session(p_handle, p_actor, p_auth_session);
  observed_time := pg_catalog.clock_timestamp();
  IF p_kind IS NULL OR p_kind NOT IN ('save','approve','publish','withdraw') OR p_id IS NULL
    OR p_version IS NULL OR p_version NOT BETWEEN 0 AND 2147483645
    OR p_factor IS DISTINCT FROM private_session.auth_factor_id OR p_challenge IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid bound media operation';
  END IF;
  SELECT * INTO existing FROM app_private.media_records WHERE id = p_id FOR UPDATE;
  IF existing.id IS NULL THEN
    IF p_kind <> 'save' OR p_version <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Media version conflict';
    END IF;
  ELSE
    IF existing.version <> p_version OR existing.portal IS DISTINCT FROM p_portal THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Media version conflict';
    END IF;
    PERFORM app_private.require_media_editor(p_actor, existing.destination, true);
  END IF;
  next_payload := CASE WHEN p_kind = 'save' THEN p_payload ELSE existing.payload END;
  IF p_kind <> 'save' AND p_payload IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unexpected media fields';
  END IF;
  PERFORM app_private.validate_media_payload(p_portal, next_payload);
  PERFORM app_private.require_media_editor(p_actor, next_payload->>'destination', true);
  -- Moving an already published record cannot silently leave content in a different feed.
  IF existing.id IS NOT NULL AND existing.destination <> next_payload->>'destination'
    AND EXISTS (SELECT 1 FROM app_private.media_publications WHERE record_id = p_id) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Withdraw before changing destination';
  END IF;
  IF p_kind = 'approve' AND existing.state <> 'draft'
    OR p_kind = 'publish' AND existing.state <> 'approved'
    OR p_kind = 'withdraw' AND NOT EXISTS (SELECT 1 FROM app_private.media_publications WHERE record_id = p_id) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Media state conflict';
  END IF;
  SELECT verified_at INTO verified_time FROM app_auth_bridge.mfa_challenges
    WHERE id = p_challenge AND factor_id = p_factor AND verified_at <= observed_time
      AND verified_at > observed_time - interval '60 seconds';
  IF NOT FOUND OR EXISTS (SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id = p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fresh bound media verification required';
  END IF;
  INSERT INTO app_private.media_mfa_uses(challenge_id, actor_id, auth_session_id, handle_digest,
    operation, record_id, expected_version, verified_at)
    VALUES(p_challenge,p_actor,p_auth_session,p_handle,p_kind,p_id,p_version,verified_time);
  next_state := CASE p_kind WHEN 'save' THEN 'draft' WHEN 'approve' THEN 'approved'
    WHEN 'publish' THEN 'published' ELSE 'withdrawn' END;
  IF (existing.id IS NULL OR existing.destination <> next_payload->>'destination')
    AND (SELECT count(*) FROM app_private.media_records WHERE portal = p_portal AND destination = next_payload->>'destination') >= 100 THEN
    RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'Media destination capacity reached';
  END IF;
  IF existing.id IS NULL THEN
    INSERT INTO app_private.media_records(id,portal,destination,version,state,payload)
      VALUES(p_id,p_portal,next_payload->>'destination',1,next_state,next_payload);
  ELSE
    UPDATE app_private.media_records SET destination = next_payload->>'destination', version = p_version + 1,
      state = next_state, payload = next_payload, updated_at = observed_time WHERE id = p_id;
  END IF;
  INSERT INTO app_private.media_versions(record_id,version,state,payload) VALUES(p_id,p_version+1,next_state,next_payload);
  IF p_kind = 'publish' THEN
    INSERT INTO app_private.media_publications(record_id,portal,destination,version,payload,published_at)
      VALUES(p_id,p_portal,next_payload->>'destination',p_version+1,next_payload,observed_time)
      ON CONFLICT(record_id) DO UPDATE SET portal=EXCLUDED.portal,destination=EXCLUDED.destination,
        version=EXCLUDED.version,payload=EXCLUDED.payload,published_at=EXCLUDED.published_at;
  ELSIF p_kind = 'withdraw' THEN
    DELETE FROM app_private.media_publications WHERE record_id = p_id;
  END IF;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'media.'||p_kind,p_id,'committed',pg_catalog.jsonb_build_object(
      'portal',p_portal,'destination',next_payload->>'destination','version',p_version+1));
  RETURN pg_catalog.jsonb_build_object('state','committed','record',app_private.media_projection(p_id));
END;
$function$;

-- Immutable media version and MFA-use evidence; no replay reset or history rewrite operation.
CREATE FUNCTION app_private.media_preserve_history()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Media history is retained';
END;
$function$;
CREATE TRIGGER media_versions_retained BEFORE UPDATE OR DELETE ON app_private.media_versions
  FOR EACH ROW EXECUTE FUNCTION app_private.media_preserve_history();
CREATE TRIGGER media_versions_no_truncate BEFORE TRUNCATE ON app_private.media_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.media_preserve_history();
CREATE TRIGGER media_mfa_uses_retained BEFORE UPDATE OR DELETE ON app_private.media_mfa_uses
  FOR EACH ROW EXECUTE FUNCTION app_private.media_preserve_history();
CREATE TRIGGER media_mfa_uses_no_truncate BEFORE TRUNCATE ON app_private.media_mfa_uses
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.media_preserve_history();

-- Cross-branch challenge replay is denied without editing the original staff function.
CREATE FUNCTION app_private.guard_media_mfa_replay()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  IF EXISTS (SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id = NEW.challenge_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verification already consumed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER deny_media_challenge_replay BEFORE INSERT ON app_private.staff_mfa_verifications
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_media_mfa_replay();

-- Only this reviewed explicit projection is callable with a publishable key. No private/draft IDs.
CREATE FUNCTION public.read_published_media(p_destination text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  IF p_destination IS NULL OR p_destination NOT IN ('home.showcase','studio.media','academy.media','portfolio.media') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid public media destination';
  END IF;
  RETURN COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'portal',portal,'title',payload->>'title','description',payload->>'description',
    'alt',payload->>'alt','url',payload->>'url','position',(payload->>'position')::integer)
    ORDER BY (payload->>'position')::integer, published_at, record_id)
    FROM app_private.media_publications WHERE destination=p_destination), '[]'::jsonb);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_published_media(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION app_private.require_media_runtime(), app_private.require_media_editor(uuid,text,boolean), app_private.validate_media_payload(text,jsonb),
  app_private.media_projection(uuid), app_private.media_list(text,uuid,uuid,text,text),
  app_private.media_change(text,uuid,uuid,text,text,uuid,integer,jsonb,uuid,uuid),
  app_private.media_preserve_history(), app_private.guard_media_mfa_replay() FROM PUBLIC, anon, authenticated, service_role, stratum_admin, stratum_media;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
