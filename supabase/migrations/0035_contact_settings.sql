-- Fixed contact-settings publication; after0034/grants0051 and role0052, then grants0053.
-- Authored 2026-11-10; NOT RUN. No environment import, arbitrary keys, booking/mail or public draft access.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.site_settings (
  key text PRIMARY KEY CHECK(key='contact'), id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483645),
  state text NOT NULL CHECK(state IN('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=8192),
  updated_at timestamptz NOT NULL CHECK(isfinite(updated_at))
);
CREATE TABLE app_private.site_settings_versions (
  key text NOT NULL REFERENCES app_private.site_settings(key) ON DELETE RESTRICT,
  version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483645),
  state text NOT NULL CHECK(state IN('draft','approved','published','withdrawn')),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=8192),
  recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)), PRIMARY KEY(key,version)
);
CREATE TABLE app_private.site_settings_publications (
  key text PRIMARY KEY REFERENCES app_private.site_settings(key) ON DELETE RESTRICT,
  version integer NOT NULL, payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=8192),
  published_at timestamptz NOT NULL CHECK(isfinite(published_at)),
  FOREIGN KEY(key,version) REFERENCES app_private.site_settings_versions(key,version) ON DELETE RESTRICT
);
ALTER TABLE app_private.site_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.site_settings_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.site_settings_publications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.site_settings,app_private.site_settings_versions,app_private.site_settings_publications
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_settings;
CREATE TRIGGER settings_versions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.site_settings_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
-- Reuse the existing cross-domain replay ledger and its retained immutable evidence, not a new MFA table.
ALTER TABLE app_private.staff_mfa_verifications ADD COLUMN settings_command_digest text
  CHECK(settings_command_digest IS NULL OR settings_command_digest ~ '^[a-f0-9]{64}$');
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('settings.save','security','directory','cofounder',true),('settings.approve','security','directory','cofounder',true),
    ('settings.publish','security','directory','cofounder',true),('settings.withdraw','security','directory','cofounder',true);
-- Policy rows bind ledger purpose only. The generic original staff mutation allowlist does not expose these operations.
CREATE FUNCTION app_private.require_settings_runtime(p_handle text,p_actor uuid,p_session uuid,p_write boolean)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_settings' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_settings','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR ((NOT p_write OR p.role='editor')
      AND EXISTS(SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section='site_content')))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current site-content authority required'; END IF;
  RETURN own_session;
END;
$function$;
-- Fixed conservative syntactic forms; validation does not prove channel ownership, consent or response availability.
CREATE FUNCTION app_private.validate_contact_settings(p_payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE contact_value jsonb; field_name text; field_limit integer; field_value text;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>8192
    OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>2 OR NOT(p_payload ?& ARRAY['contact','reviewReference'])
    OR jsonb_typeof(p_payload->'reviewReference') IS DISTINCT FROM 'string'
    OR length(p_payload->>'reviewReference') NOT BETWEEN 1 AND 200 OR p_payload->>'reviewReference'<>btrim(p_payload->>'reviewReference')
    OR p_payload->>'reviewReference' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed contact fields required'; END IF;
  contact_value:=p_payload->'contact';
  IF jsonb_typeof(contact_value) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(contact_value))<>5
    OR NOT(contact_value ?& ARRAY['whatsappUrl','whatsappEnabled','email','phone','location'])
    OR jsonb_typeof(contact_value->'whatsappEnabled') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed contact fields required'; END IF;
  FOREACH field_name IN ARRAY ARRAY['whatsappUrl','email','phone','location'] LOOP
    IF jsonb_typeof(contact_value->field_name) NOT IN('string','null') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Nullable contact text required'; END IF;
    field_value:=contact_value->>field_name;
    field_limit:=CASE field_name WHEN 'whatsappUrl' THEN 300 WHEN 'email' THEN 120 WHEN 'phone' THEN 24 ELSE 160 END;
    IF field_value IS NOT NULL AND (length(field_value) NOT BETWEEN 1 AND field_limit OR field_value<>btrim(field_value) OR field_value ~ '[[:cntrl:]]') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded plain contact text required'; END IF;
  END LOOP;
  IF contact_value->>'whatsappUrl' IS NOT NULL AND contact_value->>'whatsappUrl' !~ '^https://(chat\.whatsapp\.com/[A-Za-z0-9]{10,40}|wa\.me/[0-9]{7,15}|api\.whatsapp\.com/send\?phone=[0-9]{7,15})$'
    OR (contact_value->>'whatsappEnabled')::boolean AND contact_value->>'whatsappUrl' IS NULL
    OR contact_value->>'email' IS NOT NULL AND contact_value->>'email' !~ '^[A-Za-z0-9._+-]+@[A-Za-z0-9]+([.-][A-Za-z0-9]+)*\.[A-Za-z]{2,63}$'
    OR contact_value->>'phone' IS NOT NULL AND contact_value->>'phone' !~ '^\+?[0-9][0-9 ()-]{6,22}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical contact syntax required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.settings_projection()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('version',version,'state',state,'fields',payload,
    'published',EXISTS(SELECT 1 FROM app_private.site_settings_publications WHERE key='contact'))
  FROM app_private.site_settings WHERE key='contact';
$function$;
-- Explicit current read only. Opening the private page performs no domain read.
CREATE FUNCTION app_private.settings_read(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb;
BEGIN
  PERFORM app_private.require_settings_runtime(p_handle,p_actor,p_session,false);
  PERFORM 1 FROM app_private.site_settings WHERE key='contact' FOR UPDATE;
  reply:=jsonb_build_object('state','read','record',app_private.settings_projection());
  IF octet_length(reply::text)>32768 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Settings read exceeds bound'; END IF;
  PERFORM app_private.require_settings_runtime(p_handle,p_actor,p_session,false);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.settings_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.site_settings; operation text; expected bigint;
  payload_value jsonb; next_state text; observed timestamptz; verified timestamptz; reply jsonb;
BEGIN
  own_session:=app_private.require_settings_runtime(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>10000
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR p_command->>'kind' NOT IN('save','approve','publish','withdraw')
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^(0|[1-9][0-9]{0,9})$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact settings command required'; END IF;
  operation:=p_command->>'kind'; expected:=(p_command->>'version')::bigint;
  IF expected NOT BETWEEN 0 AND 2147483644 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE WHEN operation='save' THEN 3 ELSE 2 END)
    OR NOT(p_command ?& ARRAY['kind','version']) OR operation='save' AND NOT(p_command ? 'fields') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed settings operation required'; END IF;
  SELECT * INTO target FROM app_private.site_settings WHERE key='contact' FOR UPDATE;
  IF target.key IS NULL AND (operation<>'save' OR expected<>0) OR target.key IS NOT NULL AND target.version<>expected THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Settings version conflict'; END IF;
  IF operation='approve' AND target.state IS DISTINCT FROM 'draft' OR operation='publish' AND target.state IS DISTINCT FROM 'approved'
    OR operation='withdraw' AND NOT EXISTS(SELECT 1 FROM app_private.site_settings_publications WHERE key='contact') THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Invalid settings transition'; END IF;
  payload_value:=CASE WHEN operation='save' THEN p_command->'fields' ELSE target.payload END;
  PERFORM app_private.validate_contact_settings(payload_value);
  IF operation='save' AND EXISTS(SELECT 1 FROM app_private.site_settings_versions WHERE key='contact' AND payload->>'reviewReference'=payload_value->>'reviewReference') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='A new genuine contact review reference is required'; END IF;
  observed:=clock_timestamp();
  IF target.key IS NOT NULL AND (target.updated_at>observed OR EXISTS(SELECT 1 FROM app_private.site_settings_versions WHERE key='contact' AND recorded_at>observed)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings evidence clock unavailable'; END IF;
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh exact own verification required'; END IF;
  -- Existing ledger triggers reject every other domain's used challenge under the same shared lock.
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,settings_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'settings.'||operation,'contact',verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  next_state:=CASE operation WHEN 'save' THEN 'draft' WHEN 'approve' THEN 'approved' WHEN 'publish' THEN 'published' ELSE 'withdrawn' END;
  IF target.key IS NULL THEN
    INSERT INTO app_private.site_settings(key,version,state,payload,updated_at) VALUES('contact',expected+1,next_state,payload_value,observed);
  ELSE
    UPDATE app_private.site_settings SET version=expected+1,state=next_state,payload=payload_value,updated_at=observed WHERE key='contact';
  END IF;
  INSERT INTO app_private.site_settings_versions(key,version,state,payload,recorded_at) VALUES('contact',expected+1,next_state,payload_value,observed);
  IF operation='publish' THEN
    INSERT INTO app_private.site_settings_publications(key,version,payload,published_at) VALUES('contact',expected+1,payload_value,observed)
      ON CONFLICT(key) DO UPDATE SET version=EXCLUDED.version,payload=EXCLUDED.payload,published_at=EXCLUDED.published_at;
  ELSIF operation='withdraw' THEN DELETE FROM app_private.site_settings_publications WHERE key='contact'; END IF;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    SELECT p_actor,'settings.'||operation,id,'committed',jsonb_build_object('version',expected+1,'key','contact') FROM app_private.site_settings WHERE key='contact';
  PERFORM app_private.require_settings_runtime(p_handle,p_actor,p_session,true);
  IF verified<=clock_timestamp()-interval '60 seconds' OR verified>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings verification expired'; END IF;
  reply:=jsonb_build_object('state','committed','operation',operation,'record',app_private.settings_projection());
  IF octet_length(reply::text)>32768 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Settings receipt exceeds bound'; END IF;
  RETURN reply;
END;
$function$;
-- Current content cannot lose its identity/history or skip versions even through an accidental future writer.
CREATE FUNCTION app_private.guard_settings_record()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP='DELETE' OR current_setting('role') IS DISTINCT FROM 'stratum_settings' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings content retained'; END IF;
  PERFORM app_private.validate_contact_settings(NEW.payload);
  IF NEW.updated_at>clock_timestamp() OR TG_OP='INSERT' AND (NEW.version<>1 OR NEW.state<>'draft') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings initial version/clock required'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id<>OLD.id OR NEW.key<>OLD.key OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings identity/consecutive history required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER settings_current_guard BEFORE INSERT OR UPDATE OR DELETE ON app_private.site_settings
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_settings_record();
CREATE TRIGGER settings_current_no_truncate BEFORE TRUNCATE ON app_private.site_settings
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
-- Deferred evidence is checked against the actual final row and publication. A history insert alone is not success.
CREATE FUNCTION app_private.guard_settings_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.site_settings; previous app_private.site_settings_versions;
  evidence app_private.staff_mfa_verifications; operation_value text; command_value jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT * INTO target FROM app_private.site_settings WHERE key=NEW.key;
  IF target.key IS NULL OR NEW.version<>target.version OR NEW.state<>target.state OR NEW.payload<>target.payload
    OR NEW.recorded_at<>target.updated_at OR NEW.recorded_at>clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings final content/history mismatch'; END IF;
  operation_value:=CASE NEW.state WHEN 'draft' THEN 'save' WHEN 'approved' THEN 'approve' WHEN 'published' THEN 'publish' ELSE 'withdraw' END;
  command_value:=jsonb_build_object('kind',operation_value,'version',NEW.version-1);
  IF operation_value='save' THEN command_value:=command_value||jsonb_build_object('fields',NEW.payload); END IF;
  SELECT * INTO evidence FROM app_private.staff_mfa_verifications m
    WHERE m.operation='settings.'||operation_value AND m.target_key='contact'
      AND m.settings_command_digest=encode(sha256(convert_to(command_value::text,'UTF8')),'hex');
  IF evidence.challenge_id IS NULL OR NOT isfinite(evidence.verified_at) OR evidence.verified_at>NEW.recorded_at
    OR evidence.verified_at<=clock_timestamp()-interval '60 seconds' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact settings replay evidence required at commit'; END IF;
  PERFORM app_private.require_settings_runtime(evidence.session_digest,evidence.user_id,evidence.auth_session_id,true);
  IF NEW.version>1 THEN
    SELECT * INTO previous FROM app_private.site_settings_versions WHERE key=NEW.key AND version=NEW.version-1;
    IF previous.key IS NULL OR previous.recorded_at>NEW.recorded_at OR operation_value<>'save' AND previous.payload<>NEW.payload
      OR operation_value='approve' AND previous.state<>'draft' OR operation_value='publish' AND previous.state<>'approved' THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings prior history/transition mismatch'; END IF;
  ELSIF operation_value<>'save' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings initial draft required'; END IF;
  IF operation_value='publish' AND NOT EXISTS(SELECT 1 FROM app_private.site_settings_publications
      WHERE key=NEW.key AND version=NEW.version AND payload=NEW.payload AND published_at=NEW.recorded_at)
    OR operation_value='withdraw' AND EXISTS(SELECT 1 FROM app_private.site_settings_publications WHERE key=NEW.key) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings final publication mismatch'; END IF;
  RETURN NEW;
END;
$function$;
CREATE CONSTRAINT TRIGGER settings_history_commit AFTER INSERT ON app_private.site_settings_versions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.guard_settings_commit();
CREATE FUNCTION app_private.require_settings_history_at_commit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM app_private.site_settings_versions WHERE key=NEW.key AND version=NEW.version
    AND state=NEW.state AND payload=NEW.payload AND recorded_at=NEW.updated_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Settings matching history required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE CONSTRAINT TRIGGER settings_record_commit AFTER INSERT OR UPDATE ON app_private.site_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.require_settings_history_at_commit();
-- Public credential receives this sanitized singleton projection, never draft/history/reference/actor/private ID.
CREATE FUNCTION public.read_published_contact_settings()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('state','published','version',(SELECT version FROM app_private.site_settings_publications WHERE key='contact'),
    'contact',(SELECT payload->'contact' FROM app_private.site_settings_publications WHERE key='contact'));
$function$;
REVOKE ALL ON FUNCTION app_private.require_settings_runtime(text,uuid,uuid,boolean),app_private.validate_contact_settings(jsonb),
  app_private.settings_projection(),app_private.settings_read(text,uuid,uuid),app_private.settings_change(text,uuid,uuid,jsonb,uuid,uuid),
  app_private.guard_settings_record(),app_private.guard_settings_commit(),app_private.require_settings_history_at_commit()
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_settings;
REVOKE ALL ON FUNCTION public.read_published_contact_settings() FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_settings;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
