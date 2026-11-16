-- Forward member directory/role/section/deactivation; invitations follow separately. Authored 2026-11-10; NOT RUN.
-- After0020/grants0030, then role0031. Original owner/admission/session helpers stay unchanged.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.staff_mfa_verifications ADD COLUMN membership_command_digest text
  CHECK(membership_command_digest IS NULL OR membership_command_digest ~ '^[a-f0-9]{64}$');
CREATE TABLE app_private.member_access_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  member_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  expected_version bigint NOT NULL CHECK(expected_version>0), resulting_version bigint NOT NULL CHECK(resulting_version=expected_version+1),
  membership_kind app_private.membership_kind NOT NULL, operation text NOT NULL CHECK(operation IN('update','deactivate','reactivate')),
  role app_private.app_role NOT NULL CHECK(role<>'superuser'), is_active boolean NOT NULL, sections text[] NOT NULL,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(recorded_at)), UNIQUE(member_id,resulting_version)
);
ALTER TABLE app_private.member_access_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.member_access_history FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_members,
  stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,
  stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation;
CREATE TRIGGER member_access_history_immutable BEFORE UPDATE OR DELETE ON app_private.member_access_history FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER member_access_history_no_truncate BEFORE TRUNCATE ON app_private.member_access_history FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();

CREATE FUNCTION app_private.require_member_runtime(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_members' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_members','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Member capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current cofounder required'; END IF;
  RETURN app_private.require_live_staff_session(p_handle,p_actor,p_session);
END;
$function$;
CREATE FUNCTION app_private.member_access_projection(p_id uuid,p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p.id,'name',p.full_name,'email',p.email,'kind',p.membership_kind,'role',p.role,
    'active',p.is_active,'version',p.version,'sections',COALESCE((SELECT jsonb_agg(section ORDER BY section) FROM app_private.member_permissions WHERE user_id=p.id),'[]'::jsonb),
    'manageable',p.id<>p_actor AND NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p.id)
      AND (p.membership_kind='staff' OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor)))
  FROM app_private.profiles p WHERE p.id=p_id;
$function$;
CREATE FUNCTION app_private.member_directory(p_handle text,p_actor uuid,p_session uuid,p_after uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE documents jsonb; more boolean; next_id uuid;
BEGIN
  PERFORM app_private.require_member_runtime(p_handle,p_actor,p_session);
  WITH candidates AS (SELECT id FROM app_private.profiles WHERE p_after IS NULL OR id>p_after ORDER BY id LIMIT 51),
    visible AS (SELECT id FROM candidates ORDER BY id LIMIT 50)
  SELECT COALESCE((SELECT jsonb_agg(app_private.member_access_projection(id,p_actor) ORDER BY id) FROM visible),'[]'::jsonb),
    (SELECT count(*)>50 FROM candidates), (SELECT id FROM visible ORDER BY id DESC LIMIT 1) INTO documents,more,next_id;
  RETURN jsonb_build_object('state','directory','members',documents,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
CREATE FUNCTION app_private.member_access_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.profiles; operation text; target_id uuid; expected bigint;
  role_value app_private.app_role; sections_value text[]; observed timestamptz; verified timestamptz; command_digest text; native_operation text;
BEGIN
  own_session:=app_private.require_member_runtime(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048
    OR NOT(p_command ?& ARRAY['kind','id','version']) OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid member command'; END IF;
  operation:=p_command->>'kind'; target_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint;
  IF operation NOT IN('update','deactivate','reactivate') OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE WHEN operation='update' THEN 5 ELSE 3 END) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid member operation'; END IF;
  SELECT * INTO target FROM app_private.profiles WHERE id=target_id FOR UPDATE;
  IF target.id IS NULL OR target.id=p_actor OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=target.id)
    OR target.membership_kind='cofounder' AND NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Protected member authority required'; END IF;
  IF target.version<>expected OR expected>=999999999999999 OR operation='deactivate' AND NOT target.is_active
    OR operation='reactivate' AND target.is_active THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Member version/state conflict'; END IF;
  role_value:=target.role;
  SELECT COALESCE(array_agg(section ORDER BY section),'{}'::text[]) INTO sections_value FROM app_private.member_permissions WHERE user_id=target.id;
  IF operation='update' THEN
    IF jsonb_typeof(p_command->'role') IS DISTINCT FROM 'string' OR p_command->>'role' NOT IN('editor','viewer')
      OR jsonb_typeof(p_command->'sections') IS DISTINCT FROM 'array' OR jsonb_array_length(p_command->'sections')>9
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_command->'sections') e(value) WHERE jsonb_typeof(e.value) IS DISTINCT FROM 'string') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid member fields'; END IF;
    role_value:=(p_command->>'role')::app_private.app_role;
    SELECT COALESCE(array_agg(value ORDER BY value),'{}'::text[]) INTO sections_value FROM jsonb_array_elements_text(p_command->'sections') e(value);
    IF cardinality(sections_value)<>(SELECT count(DISTINCT value) FROM unnest(sections_value) e(value))
      OR NOT(sections_value<@ARRAY['site_content','media','courses','portfolio','faq_testimonials','team_page','inquiries','billing','customers']::text[])
      OR target.membership_kind='cofounder' AND (role_value<>'editor' OR cardinality(sections_value)<>0)
      OR role_value=target.role AND sections_value=(SELECT COALESCE(array_agg(section ORDER BY section),'{}'::text[]) FROM app_private.member_permissions WHERE user_id=target.id) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid/no-op protected access change'; END IF;
  END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at IS NOT NULL AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact fresh own verification required'; END IF;
  command_digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  native_operation:=CASE WHEN operation='deactivate' THEN 'members.deactivate' ELSE 'members.update' END;
  -- Existing ledger triggers fence every prior capability, including initial enrollment. No duplicate MFA table.
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,native_operation,target.id::text,verified,verified+interval '5 minutes',command_digest);
  UPDATE app_private.profiles SET role=role_value,is_active=CASE operation WHEN 'deactivate' THEN false WHEN 'reactivate' THEN true ELSE is_active END,
    version=version+1,updated_at=observed WHERE id=target.id;
  IF operation='update' THEN
    DELETE FROM app_private.member_permissions WHERE user_id=target.id;
    INSERT INTO app_private.member_permissions(user_id,section) SELECT target.id,value FROM unnest(sections_value) e(value);
  END IF;
  -- Permission/reactivation changes also fence all old Auth sessions; same UUID and new sign-in required.
  PERFORM app_private.write_staff_identity_revocation(target.id,'deactivation',gen_random_uuid());
  INSERT INTO app_private.member_access_history(actor_id,member_id,expected_version,resulting_version,membership_kind,operation,role,is_active,sections,challenge_id)
    SELECT p_actor,p.id,expected,p.version,p.membership_kind,operation,p.role,p.is_active,sections_value,p_challenge FROM app_private.profiles p WHERE p.id=target.id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'members.'||operation,target.id,'committed',jsonb_build_object('version',expected+1));
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','committed','operation',operation,'member',app_private.member_access_projection(target.id,p_actor));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_member_runtime(text,uuid,uuid),app_private.member_access_projection(uuid,uuid),
  app_private.member_directory(text,uuid,uuid,uuid),app_private.member_access_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,
  stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,
  stratum_staff_enrollment,stratum_staff_reconciliation,stratum_members;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
