-- After0033/grants0050. Bounded media content history/revert, NOT RUN, 2026-11-10.
-- Existing media tables and replay ledger only; public published projection is unchanged.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.media_mfa_uses DROP CONSTRAINT media_mfa_uses_operation_check;
ALTER TABLE app_private.media_mfa_uses ADD CONSTRAINT media_mfa_uses_operation_check CHECK(operation IN('save','approve','publish','withdraw','revert'));
ALTER TABLE app_private.media_mfa_uses ADD COLUMN command_digest text CHECK(command_digest ~ '^[a-f0-9]{64}$');
ALTER TABLE app_private.media_mfa_uses ADD CONSTRAINT media_revert_digest_required CHECK(operation<>'revert' OR command_digest IS NOT NULL);
ALTER FUNCTION app_private.media_list(text,uuid,uuid,text,text) RENAME TO media_list_publication_core;
ALTER FUNCTION app_private.media_change(text,uuid,uuid,text,text,uuid,integer,jsonb,uuid,uuid) RENAME TO media_change_publication_core;
REVOKE ALL ON FUNCTION app_private.media_list_publication_core(text,uuid,uuid,text,text),
  app_private.media_change_publication_core(text,uuid,uuid,text,text,uuid,integer,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media;

-- Shared staff/session locks precede media rows. Every included historical destination needs current permission.
CREATE FUNCTION app_private.media_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.media_records; retained app_private.media_versions; item app_private.media_versions;
  own_id uuid; chosen_portal text; destination_value text; cursor_version integer; entries jsonb; more boolean; next_version integer; reply jsonb;
BEGIN
  PERFORM app_private.require_media_runtime();
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>1024
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'portal') IS DISTINCT FROM 'string'
    OR p_command->>'portal' NOT IN('images','youtube','vimeo','tiktok','instagram','facebook')
    OR jsonb_typeof(p_command->'destination') IS DISTINCT FROM 'string'
    OR p_command->>'destination' NOT IN('home.showcase','studio.media','academy.media','portfolio.media') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact media read required'; END IF;
  chosen_portal:=p_command->>'portal'; destination_value:=p_command->>'destination';
  PERFORM app_private.require_media_editor(p_actor,destination_value,false);
  IF p_command->>'kind'='list' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=3 THEN
    reply:=app_private.media_list_publication_core(p_handle,p_actor,p_session,chosen_portal,destination_value);
  ELSE
    IF jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
      OR p_command->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact media record required'; END IF;
    own_id:=(p_command->>'id')::uuid;
    SELECT * INTO target FROM app_private.media_records WHERE id=own_id FOR UPDATE;
    IF target.id IS NULL OR target.portal<>chosen_portal OR target.destination<>destination_value THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current same-portal destination required'; END IF;
    IF p_command->>'kind'='history' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=5
      AND p_command ?& ARRAY['kind','portal','destination','id','beforeVersion'] AND jsonb_typeof(p_command->'beforeVersion') IN('null','number') THEN
      IF jsonb_typeof(p_command->'beforeVersion')='number' AND p_command->>'beforeVersion' !~ '^[1-9][0-9]{0,9}$' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact retained media cursor required'; END IF;
      cursor_version:=(p_command->>'beforeVersion')::integer;
      IF cursor_version IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.media_versions WHERE record_id=own_id AND version=cursor_version) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-record retained media cursor required'; END IF;
      FOR item IN SELECT * FROM app_private.media_versions WHERE record_id=own_id AND (cursor_version IS NULL OR version<cursor_version)
        ORDER BY version DESC LIMIT 11 LOOP
        PERFORM app_private.require_media_editor(p_actor,item.payload->>'destination',false);
        IF item.version NOT BETWEEN 1 AND target.version OR NOT isfinite(item.recorded_at) OR item.recorded_at>clock_timestamp() THEN
          RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Media history clock/version unavailable'; END IF;
      END LOOP;
      WITH candidates AS (SELECT v FROM app_private.media_versions v WHERE record_id=own_id AND (cursor_version IS NULL OR version<cursor_version)
        ORDER BY version DESC LIMIT 11), visible AS (SELECT v FROM candidates ORDER BY (v).version DESC LIMIT 10)
      SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('version',(v).version,'state',(v).state,'record',(v).payload,'recordedAt',(v).recorded_at)
        ORDER BY (v).version DESC) FROM visible),'[]'::jsonb),(SELECT count(*)>10 FROM candidates),
        (SELECT (v).version FROM visible ORDER BY (v).version LIMIT 1) INTO entries,more,next_version;
      reply:=jsonb_build_object('state','history','record',app_private.media_projection(own_id),'entries',entries,'nextVersion',CASE WHEN more THEN next_version ELSE NULL END);
    ELSIF p_command->>'kind'='version' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=5
      AND p_command ?& ARRAY['kind','portal','destination','id','version'] AND jsonb_typeof(p_command->'version')='number'
      AND p_command->>'version' ~ '^[1-9][0-9]{0,9}$' THEN
      cursor_version:=(p_command->>'version')::integer;
      SELECT * INTO retained FROM app_private.media_versions WHERE record_id=own_id AND version=cursor_version;
      IF retained.record_id IS NULL OR retained.version NOT BETWEEN 1 AND target.version OR NOT isfinite(retained.recorded_at)
        OR retained.recorded_at>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained media source unavailable'; END IF;
      PERFORM app_private.require_media_editor(p_actor,retained.payload->>'destination',false);
      reply:=jsonb_build_object('state','version','record',app_private.media_projection(own_id),'entry',
        jsonb_build_object('version',retained.version,'state',retained.state,'record',retained.payload,'recordedAt',retained.recorded_at));
    ELSE RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported media read'; END IF;
  END IF;
  IF octet_length(reply::text)>1048576 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Media read exceeds bound'; END IF;
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  PERFORM app_private.require_media_editor(p_actor,destination_value,false);
  RETURN reply;
END;
$function$;

-- The existing change signature is retained. Revert's payload is exactly sourceVersion/reviewReference,
-- not caller-selected restored content; SQL resolves and revalidates the original same-record version.
CREATE FUNCTION app_private.media_change(p_handle text,p_actor uuid,p_session uuid,p_kind text,p_portal text,p_id uuid,
  p_version integer,p_payload jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.media_records; source app_private.media_versions;
  source_version integer; reference_value text; copied_payload jsonb; canonical_command jsonb; observed timestamptz; verified timestamptz; reply jsonb;
BEGIN
  IF p_kind IS DISTINCT FROM 'revert' THEN
    reply:=app_private.media_change_publication_core(p_handle,p_actor,p_session,p_kind,p_portal,p_id,p_version,p_payload,p_challenge,p_factor);
    PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
    PERFORM app_private.require_media_editor(p_actor,reply->'record'->'record'->>'destination',true);
    IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
      AND isfinite(verified_at) AND verified_at>clock_timestamp()-interval '60 seconds' AND verified_at<=clock_timestamp()) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Media verification expired'; END IF;
    RETURN reply;
  END IF;
  PERFORM app_private.require_media_runtime(); PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF p_portal IS NULL OR p_portal NOT IN('images','youtube','vimeo','tiktok','instagram','facebook') OR p_id IS NULL
    OR p_version IS NULL OR p_version NOT BETWEEN 2 AND 2147483645 OR p_challenge IS NULL
    OR p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>2048
    OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>2 OR NOT(p_payload ?& ARRAY['sourceVersion','reviewReference'])
    OR jsonb_typeof(p_payload->'sourceVersion') IS DISTINCT FROM 'number' OR p_payload->>'sourceVersion' !~ '^[1-9][0-9]{0,9}$'
    OR jsonb_typeof(p_payload->'reviewReference') IS DISTINCT FROM 'string' OR length(btrim(p_payload->>'reviewReference')) NOT BETWEEN 1 AND 200
    OR p_payload->>'reviewReference'<>btrim(p_payload->>'reviewReference') OR p_payload->>'reviewReference' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed media revert required'; END IF;
  source_version:=(p_payload->>'sourceVersion')::integer; reference_value:=p_payload->>'reviewReference';
  IF source_version<1 OR source_version>=p_version THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Earlier media content required'; END IF;
  SELECT * INTO target FROM app_private.media_records WHERE id=p_id FOR UPDATE;
  SELECT * INTO source FROM app_private.media_versions WHERE record_id=p_id AND version=source_version;
  IF target.id IS NULL OR target.portal<>p_portal OR target.version<>p_version OR source.record_id IS NULL
    OR reference_value=target.payload->>'reviewReference' OR EXISTS(SELECT 1 FROM app_private.media_versions WHERE record_id=p_id AND payload->>'reviewReference'=reference_value) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact media versions and new genuine review required'; END IF;
  PERFORM app_private.require_media_editor(p_actor,target.destination,true);
  copied_payload:=source.payload||jsonb_build_object('reviewReference',reference_value);
  PERFORM app_private.validate_media_payload(p_portal,copied_payload);
  PERFORM app_private.require_media_editor(p_actor,copied_payload->>'destination',true);
  IF EXISTS(SELECT 1 FROM app_private.media_publications WHERE record_id=p_id AND destination IS DISTINCT FROM copied_payload->>'destination') THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Withdraw publication before reverting destination'; END IF;
  IF target.destination<>copied_payload->>'destination' AND (SELECT count(*) FROM app_private.media_records WHERE portal=p_portal AND destination=copied_payload->>'destination')>=100 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Media destination capacity reached'; END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.faq_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own media verification required'; END IF;
  canonical_command:=jsonb_build_object('kind','revert','portal',p_portal,'id',p_id,'version',p_version,'sourceVersion',source_version,'reviewReference',reference_value);
  INSERT INTO app_private.media_mfa_uses(challenge_id,actor_id,auth_session_id,handle_digest,operation,record_id,expected_version,verified_at,command_digest)
    VALUES(p_challenge,p_actor,p_session,p_handle,'revert',p_id,p_version,verified,encode(sha256(convert_to(canonical_command::text,'UTF8')),'hex'));
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' OR NOT isfinite(target.updated_at) OR target.updated_at>observed
    OR EXISTS(SELECT 1 FROM app_private.media_versions WHERE record_id=p_id AND (NOT isfinite(recorded_at) OR recorded_at>observed)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Media history/verification clock unavailable'; END IF;
  UPDATE app_private.media_records SET destination=copied_payload->>'destination',version=p_version+1,state='draft',payload=copied_payload,updated_at=observed WHERE id=p_id;
  INSERT INTO app_private.media_versions(record_id,version,state,payload,recorded_at) VALUES(p_id,p_version+1,'draft',copied_payload,observed);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'media.revert',p_id,'committed',jsonb_build_object('portal',p_portal,'destination',copied_payload->>'destination','version',p_version+1,'sourceVersion',source_version));
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  PERFORM app_private.require_media_editor(p_actor,target.destination,true);
  PERFORM app_private.require_media_editor(p_actor,copied_payload->>'destination',true);
  IF verified<=clock_timestamp()-interval '60 seconds' OR verified>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Media verification expired'; END IF;
  RETURN jsonb_build_object('state','reverted','operation','revert','sourceVersion',source_version,'record',app_private.media_projection(p_id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.media_read(text,uuid,uuid,jsonb),app_private.media_change(text,uuid,uuid,text,text,uuid,integer,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
