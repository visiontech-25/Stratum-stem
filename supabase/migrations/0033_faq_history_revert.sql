-- After0032/grants0049. FAQ-only history and content-only draft revert. NOT RUN, 2026-11-10.
-- Reuse faq_versions/faq_mfa_uses. No new table, public draft RPC or arbitrary content restoration.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.faq_mfa_uses DROP CONSTRAINT faq_mfa_uses_operation_check;
ALTER TABLE app_private.faq_mfa_uses ADD CONSTRAINT faq_mfa_uses_operation_check CHECK(operation IN('save','approve','publish','withdraw','revert'));
ALTER FUNCTION app_private.faq_list(text,uuid,uuid) RENAME TO faq_list_publication_core;
ALTER FUNCTION app_private.faq_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO faq_change_publication_core;
REVOKE ALL ON FUNCTION app_private.faq_list_publication_core(text,uuid,uuid),app_private.faq_change_publication_core(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights,stratum_faq;
-- A fixed read replaces the old list signature: the runtime still has exactly two functions.
CREATE FUNCTION app_private.faq_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.faq_records; retained app_private.faq_versions; own_id uuid; cursor_version integer; entries jsonb; more boolean; next_version integer; reply jsonb;
BEGIN
  PERFORM app_private.require_faq_runtime(p_handle,p_actor,p_session,false);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>512
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact FAQ read required'; END IF;
  IF p_command->>'kind'='list' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=1 THEN
    reply:=app_private.faq_list_publication_core(p_handle,p_actor,p_session);
  ELSIF p_command->>'kind'='history' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=3
    AND p_command ?& ARRAY['kind','id','beforeVersion'] AND jsonb_typeof(p_command->'id')='string'
    AND jsonb_typeof(p_command->'beforeVersion') IN('null','number') THEN
    own_id:=(p_command->>'id')::uuid;
    IF jsonb_typeof(p_command->'beforeVersion')='number' AND p_command->>'beforeVersion' !~ '^[1-9][0-9]{0,9}$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact retained version cursor required'; END IF;
    cursor_version:=(p_command->>'beforeVersion')::integer;
    SELECT * INTO target FROM app_private.faq_records WHERE id=own_id FOR UPDATE;
    IF target.id IS NULL OR cursor_version IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.faq_versions WHERE id=own_id AND version=cursor_version) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-record retained version required'; END IF;
    WITH candidates AS (SELECT v FROM app_private.faq_versions v WHERE id=own_id AND (cursor_version IS NULL OR version<cursor_version)
      ORDER BY version DESC LIMIT 11), visible AS (SELECT v FROM candidates ORDER BY (v).version DESC LIMIT 10)
    SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('version',(v).version,'state',(v).state,'fields',(v).payload,'recordedAt',(v).recorded_at)
      ORDER BY (v).version DESC) FROM visible),'[]'::jsonb),(SELECT count(*)>10 FROM candidates),
      (SELECT (v).version FROM visible ORDER BY (v).version LIMIT 1) INTO entries,more,next_version;
    reply:=jsonb_build_object('state','history','record',app_private.faq_projection(own_id),'entries',entries,'nextVersion',CASE WHEN more THEN next_version ELSE NULL END);
  ELSIF p_command->>'kind'='version' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=3
    AND p_command ?& ARRAY['kind','id','version'] AND jsonb_typeof(p_command->'id')='string'
    AND jsonb_typeof(p_command->'version')='number' AND p_command->>'version' ~ '^[1-9][0-9]{0,9}$' THEN
    own_id:=(p_command->>'id')::uuid; cursor_version:=(p_command->>'version')::integer;
    SELECT * INTO target FROM app_private.faq_records WHERE id=own_id FOR UPDATE;
    SELECT * INTO retained FROM app_private.faq_versions WHERE id=own_id AND version=cursor_version;
    IF target.id IS NULL OR retained.id IS NULL OR retained.version>target.version OR NOT isfinite(retained.recorded_at)
      OR retained.recorded_at>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained FAQ source unavailable'; END IF;
    reply:=jsonb_build_object('state','version','record',app_private.faq_projection(own_id),
      'entry',jsonb_build_object('version',retained.version,'state',retained.state,'fields',retained.payload,'recordedAt',retained.recorded_at));
  ELSE RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported FAQ read'; END IF;
  IF NOT isfinite(clock_timestamp()) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FAQ clock unavailable'; END IF;
  IF octet_length(reply::text)>4000000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='FAQ read exceeds bound'; END IF;
  PERFORM app_private.require_faq_runtime(p_handle,p_actor,p_session,false);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.faq_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.faq_records; source app_private.faq_versions;
  own_id uuid; expected bigint; source_version bigint; copied_payload jsonb; reference_value text; observed timestamptz; verified timestamptz; reply jsonb;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'revert' THEN
    reply:=app_private.faq_change_publication_core(p_handle,p_actor,p_session,p_command,p_challenge,p_factor);
    PERFORM app_private.require_faq_runtime(p_handle,p_actor,p_session,true);
    IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
      AND verified_at>clock_timestamp()-interval '60 seconds' AND verified_at<=clock_timestamp()) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FAQ verification expired'; END IF;
    RETURN reply;
  END IF;
  own_session:=app_private.require_faq_runtime(p_handle,p_actor,p_session,true);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>5
    OR NOT(p_command ?& ARRAY['kind','id','version','sourceVersion','reviewReference']) OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,9}$'
    OR jsonb_typeof(p_command->'sourceVersion') IS DISTINCT FROM 'number' OR p_command->>'sourceVersion' !~ '^[1-9][0-9]{0,9}$'
    OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string' OR length(btrim(p_command->>'reviewReference')) NOT BETWEEN 1 AND 200
    OR p_command->>'reviewReference'<>btrim(p_command->>'reviewReference') OR p_command->>'reviewReference' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed FAQ content revert required'; END IF;
  own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint; source_version:=(p_command->>'sourceVersion')::bigint;
  reference_value:=p_command->>'reviewReference';
  IF expected NOT BETWEEN 1 AND 2147483644 OR source_version<1 OR source_version>=expected THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Earlier FAQ content version required'; END IF;
  SELECT * INTO target FROM app_private.faq_records WHERE id=own_id FOR UPDATE;
  SELECT * INTO source FROM app_private.faq_versions WHERE id=own_id AND version=source_version;
  IF target.id IS NULL OR target.version<>expected OR source.id IS NULL OR reference_value=target.payload->>'reviewReference'
    OR EXISTS(SELECT 1 FROM app_private.faq_versions WHERE id=own_id AND payload->>'reviewReference'=reference_value) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current FAQ version and distinct genuine review required'; END IF;
  -- Only validated FAQ content is copied. Historical state/publication/approval are never restored.
  copied_payload:=source.payload||jsonb_build_object('reviewReference',reference_value);
  PERFORM app_private.validate_faq_payload(copied_payload);
  IF EXISTS(SELECT 1 FROM app_private.faq_publications WHERE id=own_id AND payload->>'destination' IS DISTINCT FROM source.payload->>'destination') THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Withdraw publication before reverting to another destination'; END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at IS NOT NULL AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own FAQ revert verification required'; END IF;
  INSERT INTO app_private.faq_mfa_uses(challenge_id,actor_id,handle_digest,record_id,operation,expected_version,command_digest)
    VALUES(p_challenge,p_actor,p_handle,own_id,'revert',expected,encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  PERFORM app_private.require_faq_runtime(p_handle,p_actor,p_session,true); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' OR NOT isfinite(source.recorded_at) OR source.recorded_at>observed
    OR EXISTS(SELECT 1 FROM app_private.faq_versions WHERE id=own_id AND (NOT isfinite(recorded_at) OR recorded_at>observed)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FAQ history/verification clock unavailable'; END IF;
  UPDATE app_private.faq_records SET version=version+1,state='draft',payload=copied_payload WHERE id=own_id;
  INSERT INTO app_private.faq_versions(id,version,state,payload,recorded_at) VALUES(own_id,expected+1,'draft',copied_payload,observed);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'faq.revert',own_id,'committed',jsonb_build_object('version',expected+1,'sourceVersion',source_version,'destination',copied_payload->>'destination'));
  PERFORM app_private.require_faq_runtime(p_handle,p_actor,p_session,true);
  IF verified<=clock_timestamp()-interval '60 seconds' OR verified>clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='FAQ revert verification expired'; END IF;
  RETURN jsonb_build_object('state','reverted','operation','revert','sourceVersion',source_version,'record',app_private.faq_projection(own_id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.faq_read(text,uuid,uuid,jsonb),app_private.faq_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights,stratum_faq;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
