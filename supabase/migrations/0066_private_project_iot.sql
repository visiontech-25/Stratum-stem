-- After role0078; followed by grant0079. Forward source; installation is an operator action.
-- Existing portfolio authority/publication remains authoritative. Credentials are AES-GCM ciphertext only.
-- Public acquisition is on demand, one 15-second lease per project and at most60 acquisitions/minute globally.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Preserve the existing validator OID and every0060 field check. Stop on an unexpected installed definition.
DO $migration$
DECLARE definition text; restriction text := ' OR c->>''slug''<>''live-demo''';
BEGIN
  definition := pg_get_functiondef('app_private.validate_content_payload(text,jsonb)'::regprocedure);
  IF length(definition)-length(replace(definition,restriction,'')) <> length(restriction) THEN
    RAISE EXCEPTION 'Expected0060 single-project restriction not found exactly once';
  END IF;
  EXECUTE replace(replace(definition,restriction,''),'Dashboard belongs to the single live demo, separate from simulations',
    'Dashboard requires a portfolio project, separate from simulations');
END;
$migration$;

ALTER TABLE app_private.staff_mfa_verifications ADD COLUMN iot_command_digest text
  CHECK(iot_command_digest IS NULL OR iot_command_digest ~ '^[a-f0-9]{64}$');
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
SELECT 'iot.'||kind,'security','directory','cofounder',true FROM unnest(ARRAY['configure','verify','disable']) kind;

CREATE TABLE app_private.iot_connections (
  id uuid PRIMARY KEY REFERENCES app_private.content_records(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483645),
  credential_version integer NOT NULL CHECK(credential_version BETWEEN 1 AND version),
  envelope text NOT NULL CHECK(length(envelope)<=4200 AND envelope ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{22}$'),
  enabled boolean NOT NULL DEFAULT false, verified_dashboard jsonb,
  sample jsonb CHECK(sample IS NULL OR octet_length(sample::text)<=8192),
  lease_id uuid, lease_until timestamptz, received_at timestamptz,
  updated_at timestamptz NOT NULL CHECK(isfinite(updated_at)),
  CHECK(NOT enabled OR verified_dashboard IS NOT NULL),
  CHECK((lease_id IS NULL)=(lease_until IS NULL)),
  CHECK(lease_until IS NULL OR isfinite(lease_until)), CHECK(received_at IS NULL OR isfinite(received_at))
);
CREATE TABLE app_private.iot_changes (
  id uuid NOT NULL REFERENCES app_private.iot_connections(id) ON DELETE RESTRICT,
  version integer NOT NULL, command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  review_reference text NOT NULL CHECK(length(review_reference) BETWEEN 1 AND 200),
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL CHECK(isfinite(recorded_at)), PRIMARY KEY(id,version)
);
CREATE TABLE app_private.iot_acquisition_budget (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  window_start timestamptz NOT NULL CHECK(isfinite(window_start)), count integer NOT NULL CHECK(count BETWEEN 0 AND 60)
);
ALTER TABLE app_private.iot_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.iot_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.iot_acquisition_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.iot_connections,app_private.iot_changes,app_private.iot_acquisition_budget
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_iot_admin,stratum_iot_reader;
CREATE TRIGGER iot_changes_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.iot_changes
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();

CREATE FUNCTION app_private.require_iot_staff(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_iot_admin' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_iot_admin','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='IoT management capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR p.role='editor'
      AND EXISTS(SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section='portfolio'))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current portfolio editing authority required'; END IF;
  RETURN own_session;
END;
$function$;

CREATE FUNCTION app_private.iot_projection(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',c.id,'version',coalesce(i.version,0),'dashboard',c.payload->'content'->'details'->'dashboard',
    'configured',i.id IS NOT NULL,'enabled',coalesce(i.enabled,false),
    'verified',coalesce(i.enabled AND i.verified_dashboard=c.payload->'content'->'details'->'dashboard',false),
    'envelope',i.envelope,'credentialVersion',coalesce(i.credential_version,0),'sample',i.sample)
  FROM app_private.content_records c LEFT JOIN app_private.iot_connections i ON i.id=c.id
  WHERE c.id=p_id AND c.portal='portfolio' AND c.payload->'content'->'details' ? 'dashboard';
$function$;

CREATE FUNCTION app_private.validate_iot_sample(p_sample jsonb,p_dashboard jsonb,p_previous jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE observed timestamptz; widget jsonb; value jsonb; bucket record; metric record;
BEGIN
  IF jsonb_typeof(p_sample) IS DISTINCT FROM 'object' OR octet_length(p_sample::text)>8192 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded observation required'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_sample))<>3 OR NOT(p_sample ?& ARRAY['observedAt','sequence','values'])
    OR jsonb_typeof(p_sample->'observedAt') IS DISTINCT FROM 'string'
    OR p_sample->>'observedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
    OR jsonb_typeof(p_sample->'sequence') IS DISTINCT FROM 'number' OR p_sample->>'sequence' !~ '^(0|[1-9][0-9]{0,15})$'
    OR (p_sample->>'sequence')::numeric>9007199254740991 OR jsonb_typeof(p_sample->'values') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact observation fields required'; END IF;
  observed:=(p_sample->>'observedAt')::timestamptz;
  IF NOT isfinite(observed) OR observed>clock_timestamp() OR observed<=clock_timestamp()-interval '30 seconds'
    OR p_previous IS NOT NULL AND ((p_sample->>'sequence')::numeric<=(p_previous->>'sequence')::numeric
      OR observed<=(p_previous->>'observedAt')::timestamptz) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fresh increasing observation required'; END IF;
  FOR bucket IN SELECT * FROM jsonb_each(p_sample->'values') LOOP
    IF jsonb_typeof(bucket.value) IS DISTINCT FROM 'object'
      OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_dashboard->'buckets') b WHERE b->>'key'=bucket.key) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Configured bucket required'; END IF;
    FOR metric IN SELECT * FROM jsonb_each(bucket.value) LOOP
      IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_dashboard->'widgets') w
        WHERE w->>'bucket'=bucket.key AND w->>'metric'=metric.key) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Configured metric required'; END IF;
    END LOOP;
  END LOOP;
  FOR widget IN SELECT * FROM jsonb_array_elements(p_dashboard->'widgets') LOOP
    value:=p_sample->'values'->(widget->>'bucket')->(widget->>'metric');
    IF widget->>'display'='status' THEN
      IF jsonb_typeof(value) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Boolean observation required'; END IF;
    ELSE
      IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Numeric observation required'; END IF;
      IF (value::text)::numeric NOT BETWEEN -1000000000 AND 1000000000
        OR widget->>'display'='gauge' AND ((value::text)::numeric<(widget->>'minimum')::numeric OR (value::text)::numeric>(widget->>'maximum')::numeric) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Observation outside reviewed range'; END IF;
    END IF;
  END LOOP;
END;
$function$;

CREATE FUNCTION app_private.iot_admin_read(p_handle text,p_actor uuid,p_session uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE result jsonb;
BEGIN
  PERFORM app_private.require_iot_staff(p_handle,p_actor,p_session);
  result:=app_private.iot_projection(p_id);
  IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Existing dashboard project required'; END IF;
  RETURN result;
END;
$function$;

CREATE FUNCTION app_private.iot_admin_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.content_records; connection app_private.iot_connections;
  own_id uuid; expected integer; operation text; verified_at_value timestamptz; observed timestamptz; command_digest text;
BEGIN
  own_session:=app_private.require_iot_staff(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>16000 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded IoT command required'; END IF;
  operation:=p_command->>'kind';
  IF operation IS NULL OR operation NOT IN('configure','verify','disable')
    OR NOT(p_command ?& ARRAY['kind','id','version','reviewReference'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE operation WHEN 'configure' THEN 5 WHEN 'verify' THEN 6 ELSE 4 END)
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR p_command->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^(0|[1-9][0-9]{0,9})$'
    OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string'
    OR length(p_command->>'reviewReference') NOT BETWEEN 1 AND 200 OR p_command->>'reviewReference'<>btrim(p_command->>'reviewReference')
    OR p_command->>'reviewReference' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact IoT command required'; END IF;
  own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::integer;
  IF expected NOT BETWEEN 0 AND 2147483644 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='IoT version bound exceeded'; END IF;
  SELECT * INTO target FROM app_private.content_records WHERE id=own_id FOR UPDATE;
  IF target.portal IS DISTINCT FROM 'portfolio' OR NOT(target.payload->'content'->'details' ? 'dashboard') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Dashboard project required'; END IF;
  SELECT * INTO connection FROM app_private.iot_connections WHERE id=own_id FOR UPDATE;
  IF coalesce(connection.version,0)<>expected OR connection.id IS NULL AND operation<>'configure' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='IoT configuration conflict'; END IF;
  observed:=clock_timestamp();
  IF connection.updated_at>observed THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='IoT clock unavailable'; END IF;
  SELECT verified_at INTO verified_at_value FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified_at_value IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own IoT verification required'; END IF;
  command_digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,iot_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'iot.'||operation,own_id::text,verified_at_value,verified_at_value+interval '5 minutes',command_digest);
  IF operation='configure' THEN
    IF jsonb_typeof(p_command->'envelope') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Sealed connection required'; END IF;
    INSERT INTO app_private.iot_connections(id,version,credential_version,envelope,updated_at)
      VALUES(own_id,expected+1,expected+1,p_command->>'envelope',observed)
      ON CONFLICT(id) DO UPDATE SET version=expected+1,credential_version=expected+1,envelope=EXCLUDED.envelope,enabled=false,
        verified_dashboard=NULL,sample=NULL,received_at=NULL,lease_id=NULL,lease_until=NULL,updated_at=observed;
  ELSIF operation='verify' THEN
    IF p_command->'dashboard' IS DISTINCT FROM target.payload->'content'->'details'->'dashboard' THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact dashboard verification required'; END IF;
    PERFORM app_private.validate_iot_sample(p_command->'sample',p_command->'dashboard',connection.sample);
    UPDATE app_private.iot_connections SET version=expected+1,enabled=true,verified_dashboard=p_command->'dashboard',
      sample=p_command->'sample',received_at=observed,lease_id=NULL,lease_until=NULL,updated_at=observed WHERE id=own_id;
  ELSE
    UPDATE app_private.iot_connections SET version=expected+1,enabled=false,verified_dashboard=NULL,sample=NULL,received_at=NULL,
      lease_id=NULL,lease_until=NULL,updated_at=observed WHERE id=own_id;
  END IF;
  INSERT INTO app_private.iot_changes(id,version,command_digest,review_reference,challenge_id,recorded_at)
    VALUES(own_id,expected+1,command_digest,p_command->>'reviewReference',p_challenge,observed);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'iot.'||operation,own_id,'committed',jsonb_build_object('version',expected+1));
  PERFORM app_private.require_iot_staff(p_handle,p_actor,p_session);
  IF verified_at_value<=clock_timestamp()-interval '60 seconds' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='IoT proof expired'; END IF;
  RETURN app_private.iot_projection(own_id);
END;
$function$;

CREATE FUNCTION app_private.guard_iot_change_commit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE proof app_private.staff_mfa_verifications; connection app_private.iot_connections;
BEGIN
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id;
  SELECT * INTO connection FROM app_private.iot_connections WHERE id=NEW.id;
  IF proof.iot_command_digest IS DISTINCT FROM NEW.command_digest OR proof.target_key IS DISTINCT FROM NEW.id::text
    OR proof.operation NOT IN('iot.configure','iot.verify','iot.disable') OR proof.verified_at<=clock_timestamp()-interval '60 seconds'
    OR proof.verified_at>NEW.recorded_at OR NEW.recorded_at>clock_timestamp() OR connection.version IS DISTINCT FROM NEW.version THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Final IoT command proof required'; END IF;
  PERFORM app_private.require_iot_staff(proof.session_digest,proof.user_id,proof.auth_session_id);
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER iot_change_commit AFTER INSERT ON app_private.iot_changes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.guard_iot_change_commit();

CREATE FUNCTION app_private.guard_iot_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF NEW.portal<>'portfolio' OR NOT(NEW.payload->'content'->'details' ? 'dashboard') THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='content_records' THEN
    IF NEW.state NOT IN('approved','published') THEN RETURN NEW; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF NOT EXISTS(SELECT 1 FROM app_private.iot_connections i WHERE i.id=NEW.id AND i.enabled
    AND i.verified_dashboard=NEW.payload->'content'->'details'->'dashboard') THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Verify this exact project dashboard before approval or publication'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER iot_content_approval BEFORE INSERT OR UPDATE ON app_private.content_records
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_iot_publication();
CREATE TRIGGER iot_content_publication BEFORE INSERT OR UPDATE ON app_private.content_publications
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_iot_publication();

-- Filter legacy/unverified and subsequently disabled dashboards before any public fields or hydration data leave SQL.
-- Existing public callable/grants and non-IoT catalogue behavior are preserved.
CREATE OR REPLACE FUNCTION public.read_published_content(p_portal text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb;
BEGIN
  IF p_portal IS NULL OR p_portal NOT IN('copy','links','services','courses','portfolio','testimonials') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed public portal required'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('publicId',r.public_id,'version',p.version,'fields',p.payload->'content')
    ORDER BY (p.payload->'content'->>'position')::integer,r.public_id),'[]'::jsonb) INTO reply
    FROM app_private.content_publications p JOIN app_private.content_records r ON r.id=p.id
    LEFT JOIN app_private.iot_connections i ON i.id=p.id
    WHERE p.portal=p_portal AND (p.portal<>'portfolio' OR NOT(p.payload->'content'->'details' ? 'dashboard')
      OR coalesce(i.enabled,false) AND i.verified_dashboard=p.payload->'content'->'details'->'dashboard');
  IF octet_length(reply::text)>4000000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Published portal exceeds bound'; END IF;
  RETURN reply;
END;
$function$;

CREATE FUNCTION app_private.require_iot_reader() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_iot_reader' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_iot_reader','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Isolated IoT acquisition required'; END IF;
END;
$function$;

CREATE FUNCTION app_private.iot_public_projection(p_slug text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE publication app_private.content_publications; connection app_private.iot_connections; observed timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO publication FROM app_private.content_publications WHERE portal='portfolio' AND slug=p_slug;
  SELECT * INTO connection FROM app_private.iot_connections WHERE id=publication.id;
  IF publication.id IS NULL OR NOT coalesce(connection.enabled,false)
    OR connection.verified_dashboard IS DISTINCT FROM publication.payload->'content'->'details'->'dashboard' THEN
    RETURN jsonb_build_object('state','waiting','slug',p_slug); END IF;
  IF connection.sample IS NULL OR (connection.sample->>'observedAt')::timestamptz<=observed-interval '30 seconds'
    OR (connection.sample->>'observedAt')::timestamptz>observed THEN
    RETURN jsonb_build_object('state','offline','slug',p_slug,'publicationVersion',publication.version); END IF;
  RETURN jsonb_build_object('state','live','slug',p_slug,'publicationVersion',publication.version,
    'sample',connection.sample,'checkedAt',to_char(observed AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END;
$function$;

CREATE FUNCTION app_private.iot_live_claim(p_slug text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE publication app_private.content_publications; connection app_private.iot_connections; budget app_private.iot_acquisition_budget;
  observed timestamptz:=clock_timestamp(); claim uuid;
BEGIN
  PERFORM app_private.require_iot_reader();
  IF p_slug IS NULL OR length(p_slug)>80 OR p_slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical project required'; END IF;
  -- Same lock order as staff publication/disable prevents a withdrawn generation from being returned.
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT * INTO publication FROM app_private.content_publications WHERE portal='portfolio' AND slug=p_slug;
  SELECT * INTO connection FROM app_private.iot_connections WHERE id=publication.id FOR UPDATE;
  IF publication.id IS NULL OR NOT coalesce(connection.enabled,false)
    OR connection.verified_dashboard IS DISTINCT FROM publication.payload->'content'->'details'->'dashboard'
    OR connection.lease_until>observed THEN RETURN app_private.iot_public_projection(p_slug); END IF;
  INSERT INTO app_private.iot_acquisition_budget(singleton,window_start,count) VALUES(true,observed,0) ON CONFLICT DO NOTHING;
  SELECT * INTO budget FROM app_private.iot_acquisition_budget WHERE singleton FOR UPDATE;
  IF budget.window_start>observed THEN RETURN jsonb_build_object('state','unavailable','slug',p_slug); END IF;
  IF budget.window_start<=observed-interval '1 minute' THEN
    UPDATE app_private.iot_acquisition_budget SET window_start=observed,count=0 WHERE singleton; budget.count:=0;
  END IF;
  IF budget.count>=60 THEN RETURN app_private.iot_public_projection(p_slug); END IF;
  UPDATE app_private.iot_acquisition_budget SET count=count+1 WHERE singleton;
  claim:=gen_random_uuid();
  UPDATE app_private.iot_connections SET lease_id=claim,lease_until=observed+interval '15 seconds' WHERE id=connection.id;
  RETURN jsonb_build_object('state','claimed','slug',p_slug,'id',connection.id,'version',connection.version,
    'credentialVersion',connection.credential_version,'envelope',connection.envelope,'claimId',claim,
    'publicationVersion',publication.version,'dashboard',connection.verified_dashboard,'previous',connection.sample);
END;
$function$;

CREATE FUNCTION app_private.iot_live_record(p_slug text,p_claim uuid,p_version integer,p_sample jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE publication app_private.content_publications; connection app_private.iot_connections;
BEGIN
  PERFORM app_private.require_iot_reader();
  IF p_slug IS NULL OR length(p_slug)>80 OR p_slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical project required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT * INTO publication FROM app_private.content_publications WHERE portal='portfolio' AND slug=p_slug;
  SELECT * INTO connection FROM app_private.iot_connections WHERE id=publication.id FOR UPDATE;
  IF publication.id IS NULL OR NOT coalesce(connection.enabled,false) OR connection.version IS DISTINCT FROM p_version
    OR p_claim IS NULL OR connection.lease_id IS NULL OR connection.lease_until IS NULL
    OR connection.lease_id IS DISTINCT FROM p_claim OR connection.lease_until<=clock_timestamp()
    OR connection.verified_dashboard IS DISTINCT FROM publication.payload->'content'->'details'->'dashboard' THEN
    RETURN jsonb_build_object('state','waiting','slug',p_slug); END IF;
  IF p_sample IS NOT NULL THEN
    PERFORM app_private.validate_iot_sample(p_sample,connection.verified_dashboard,connection.sample);
    UPDATE app_private.iot_connections SET sample=p_sample,received_at=clock_timestamp() WHERE id=connection.id;
  END IF;
  -- Retain the lease deadline as the cooldown; a lost request cannot create a reconnect loop.
  RETURN app_private.iot_public_projection(p_slug);
END;
$function$;

REVOKE ALL ON FUNCTION app_private.require_iot_staff(text,uuid,uuid),app_private.iot_projection(uuid),
  app_private.validate_iot_sample(jsonb,jsonb,jsonb),app_private.iot_admin_read(text,uuid,uuid,uuid),
  app_private.iot_admin_change(text,uuid,uuid,jsonb,uuid,uuid),app_private.guard_iot_change_commit(),
  app_private.guard_iot_publication(),app_private.require_iot_reader(),
  app_private.iot_public_projection(text),app_private.iot_live_claim(text),app_private.iot_live_record(text,uuid,integer,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_iot_admin,stratum_iot_reader;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
