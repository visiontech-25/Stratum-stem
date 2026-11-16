-- After member0021/grants0032, then invitation role0033. Authored 2026-11-10; NOT RUN.
-- Reuses staff_invitations; no membership activation or provider send is performed here.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.staff_invitations
  ADD COLUMN token_envelope text CHECK(token_envelope IS NULL OR length(token_envelope) BETWEEN 100 AND 256),
  ADD COLUMN delivery_state text NOT NULL DEFAULT 'unavailable' CHECK(delivery_state IN('unavailable','queued','attempted_unknown','provider_accepted','failed')),
  ADD COLUMN delivery_attempt_id uuid,
  ADD COLUMN delivery_attempted_at timestamptz CHECK(delivery_attempted_at IS NULL OR isfinite(delivery_attempted_at)),
  ADD COLUMN delivery_provider_id uuid,
  ADD CONSTRAINT invitation_delivery_attempt CHECK((delivery_state IN('attempted_unknown','provider_accepted','failed'))=(delivery_attempt_id IS NOT NULL AND delivery_attempted_at IS NOT NULL)),
  ADD CONSTRAINT invitation_delivery_envelope CHECK(delivery_state='unavailable' OR token_envelope IS NOT NULL);
CREATE TABLE app_private.staff_invitation_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invitation_id uuid NOT NULL REFERENCES app_private.staff_invitations(id) ON DELETE RESTRICT,
  version bigint NOT NULL CHECK(version>0), actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  operation text NOT NULL CHECK(operation IN('create','resend','revoke','accept')), token_digest text NOT NULL CHECK(token_digest ~ '^[a-f0-9]{64}$'),
  state app_private.invitation_state NOT NULL, intended_user_id uuid NOT NULL, target_kind app_private.membership_kind NOT NULL,
  proposed_role app_private.app_role NOT NULL, proposed_sections text[] NOT NULL, expires_at timestamptz NOT NULL CHECK(isfinite(expires_at)),
  challenge_id uuid UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(recorded_at)), UNIQUE(invitation_id,version)
);
ALTER TABLE app_private.staff_invitation_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.staff_invitation_history FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_members,stratum_invitations,
  stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,
  stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation;
CREATE TRIGGER invitation_history_immutable BEFORE UPDATE OR DELETE ON app_private.staff_invitation_history FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER invitation_history_no_truncate BEFORE TRUNCATE ON app_private.staff_invitation_history FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE FUNCTION app_private.guard_invitation_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation evidence is retained'; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.intended_email IS DISTINCT FROM OLD.intended_email
    OR NEW.intended_user_id IS DISTINCT FROM OLD.intended_user_id OR NEW.target_kind IS DISTINCT FROM OLD.target_kind
    OR NEW.proposed_role IS DISTINCT FROM OLD.proposed_role OR NEW.proposed_sections IS DISTINCT FROM OLD.proposed_sections
    OR NEW.inviter_id IS DISTINCT FROM OLD.inviter_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR OLD.state<>'pending' AND NEW IS DISTINCT FROM OLD
    OR OLD.state='pending' AND NEW.state<>'pending' AND NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Protected invitation identity is immutable'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER invitation_identity_immutable BEFORE UPDATE OR DELETE ON app_private.staff_invitations FOR EACH ROW EXECUTE FUNCTION app_private.guard_invitation_identity();
CREATE TRIGGER invitation_no_truncate BEFORE TRUNCATE ON app_private.staff_invitations FOR EACH STATEMENT EXECUTE FUNCTION app_private.guard_invitation_identity();
CREATE FUNCTION app_private.require_invitation_runtime(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_invitations' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_invitations','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1); PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current cofounder required'; END IF;
  RETURN app_private.require_live_staff_session(p_handle,p_actor,p_session);
END;
$function$;
CREATE FUNCTION app_private.invitation_projection(p_id uuid,p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',i.id,'intendedUserId',i.intended_user_id,'email',i.intended_email,'targetKind',i.target_kind,
    'role',i.proposed_role,'sections',i.proposed_sections,'state',i.state,'version',i.version,'expiresAt',i.expires_at,'delivery',i.delivery_state,
    'manageable',i.state='pending' AND (i.target_kind='staff' OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor)))
  FROM app_private.staff_invitations i WHERE i.id=p_id;
$function$;
CREATE FUNCTION app_private.invitation_list(p_handle text,p_actor uuid,p_session uuid,p_after uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE records jsonb; more boolean; next_id uuid;
BEGIN
  PERFORM app_private.require_invitation_runtime(p_handle,p_actor,p_session);
  WITH candidates AS (SELECT id FROM app_private.staff_invitations WHERE p_after IS NULL OR id>p_after ORDER BY id LIMIT 51),
    visible AS (SELECT id FROM candidates ORDER BY id LIMIT 50)
  SELECT COALESCE((SELECT jsonb_agg(app_private.invitation_projection(id,p_actor) ORDER BY id) FROM visible),'[]'::jsonb),
    (SELECT count(*)>50 FROM candidates),(SELECT id FROM visible ORDER BY id DESC LIMIT 1) INTO records,more,next_id;
  RETURN jsonb_build_object('state','invitations','invitations',records,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
CREATE FUNCTION app_private.invitation_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.staff_invitations; operation text; target_id uuid; expected bigint;
  fields jsonb; intended uuid; email_value text; target_kind_value app_private.membership_kind; role_value app_private.app_role; sections_value text[];
  observed timestamptz; verified timestamptz; token_digest_value text; envelope_value text; native_operation text;
BEGIN
  own_session:=app_private.require_invitation_runtime(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>4096
    OR NOT(p_command ?& ARRAY['kind','id','version']) OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR p_command->>'version' !~ '^(0|[1-9][0-9]{0,14})$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid invitation command'; END IF;
  operation:=p_command->>'kind'; target_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint;
  IF operation NOT IN('create','resend','revoke') OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE operation WHEN 'create' THEN 6 WHEN 'resend' THEN 5 ELSE 3 END) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid invitation operation'; END IF;
  SELECT * INTO target FROM app_private.staff_invitations WHERE id=target_id FOR UPDATE;
  observed:=clock_timestamp();
  IF operation='create' THEN
    fields:=p_command->'fields';
    IF target.id IS NOT NULL OR expected<>0 OR jsonb_typeof(fields) IS DISTINCT FROM 'object'
      OR NOT(fields ?& ARRAY['intendedUserId','email','targetKind','role','sections']) OR (SELECT count(*) FROM jsonb_object_keys(fields))<>5
      OR jsonb_typeof(fields->'intendedUserId') IS DISTINCT FROM 'string' OR jsonb_typeof(fields->'email') IS DISTINCT FROM 'string'
      OR jsonb_typeof(fields->'targetKind') IS DISTINCT FROM 'string' OR fields->>'targetKind' NOT IN('cofounder','staff')
      OR jsonb_typeof(fields->'role') IS DISTINCT FROM 'string' OR fields->>'role' NOT IN('editor','viewer')
      OR jsonb_typeof(fields->'sections') IS DISTINCT FROM 'array' OR jsonb_array_length(fields->'sections')>9
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(fields->'sections') e(value) WHERE jsonb_typeof(value) IS DISTINCT FROM 'string') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid invitation fields'; END IF;
    intended:=(fields->>'intendedUserId')::uuid; email_value:=fields->>'email';
    target_kind_value:=(fields->>'targetKind')::app_private.membership_kind; role_value:=(fields->>'role')::app_private.app_role;
    SELECT COALESCE(array_agg(value ORDER BY value),'{}'::text[]) INTO sections_value FROM jsonb_array_elements_text(fields->'sections') e(value);
    IF intended=p_actor OR email_value<>lower(btrim(email_value)) OR length(email_value) NOT BETWEEN 3 AND 320
      OR cardinality(sections_value)<>(SELECT count(DISTINCT value) FROM unnest(sections_value) e(value))
      OR NOT(sections_value<@ARRAY['site_content','media','courses','portfolio','faq_testimonials','team_page','inquiries','billing','customers']::text[])
      OR target_kind_value='cofounder' AND (role_value<>'editor' OR cardinality(sections_value)<>0 OR NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor))
      OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=intended)
      OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.users WHERE id=intended AND lower(btrim(email))=email_value AND email_confirmed_at IS NOT NULL
        AND isfinite(email_confirmed_at) AND email_confirmed_at<=observed AND (banned_until IS NULL OR banned_until<=observed))
      OR EXISTS(SELECT 1 FROM app_private.staff_invitations WHERE intended_user_id=intended AND state='pending') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact verified intended identity/owner authority required'; END IF;
  ELSE
    IF target.id IS NULL OR target.state<>'pending' OR target.version<>expected OR expected>=999999999999999
      OR target.target_kind='cofounder' AND NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation scope/version/authority required'; END IF;
    IF operation='resend' AND (target.delivery_state='attempted_unknown' OR target.created_at>observed-interval '60 seconds'
      OR EXISTS(SELECT 1 FROM app_private.staff_invitation_history h WHERE h.invitation_id=target.id AND h.operation='resend' AND h.recorded_at>observed-interval '60 seconds')
      OR target.created_at+interval '7 days'<=observed+interval '1 hour' OR target.intended_user_id IS NULL
      OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=target.intended_user_id)
      OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.users WHERE id=target.intended_user_id AND lower(btrim(email))=target.intended_email
        AND email_confirmed_at IS NOT NULL AND email_confirmed_at<=observed AND (banned_until IS NULL OR banned_until<=observed))) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation rotation unavailable'; END IF;
  END IF;
  IF operation<>'revoke' THEN
    token_digest_value:=p_command->>'tokenDigest'; envelope_value:=p_command->>'tokenEnvelope';
    IF jsonb_typeof(p_command->'tokenDigest') IS DISTINCT FROM 'string' OR token_digest_value !~ '^[a-f0-9]{64}$'
      OR jsonb_typeof(p_command->'tokenEnvelope') IS DISTINCT FROM 'string' OR envelope_value !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{58}\.[A-Za-z0-9_-]{22}$'
      OR token_digest_value IS NOT DISTINCT FROM target.token_digest THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid sealed token rotation'; END IF;
  END IF;
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor AND verified_at IS NOT NULL
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own invitation verification required'; END IF;
  native_operation:=CASE operation WHEN 'create' THEN 'members.invite' WHEN 'resend' THEN 'members.resend' ELSE 'members.revoke_invitation' END;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,native_operation,target_id::text,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  IF operation='create' THEN
    INSERT INTO app_private.staff_invitations(id,token_digest,intended_email,intended_user_id,target_kind,proposed_role,proposed_sections,inviter_id,created_at,expires_at,token_envelope,delivery_state)
      VALUES(target_id,token_digest_value,email_value,intended,target_kind_value,role_value,sections_value,p_actor,observed,observed+interval '24 hours',envelope_value,'queued');
  ELSIF operation='resend' THEN
    UPDATE app_private.staff_invitations SET token_digest=token_digest_value,token_envelope=envelope_value,version=version+1,
      expires_at=least(created_at+interval '7 days',observed+interval '24 hours'),delivery_state='queued',delivery_attempt_id=NULL,delivery_attempted_at=NULL,delivery_provider_id=NULL WHERE id=target_id;
  ELSE
    UPDATE app_private.staff_invitations SET state='revoked',version=version+1 WHERE id=target_id;
  END IF;
  INSERT INTO app_private.staff_invitation_history(invitation_id,version,actor_id,operation,token_digest,state,intended_user_id,target_kind,proposed_role,proposed_sections,expires_at,challenge_id)
    SELECT id,version,p_actor,operation,token_digest,state,intended_user_id,target_kind,proposed_role,proposed_sections,expires_at,p_challenge FROM app_private.staff_invitations WHERE id=target_id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'invitations.'||operation,target_id,'committed',jsonb_build_object('version',expected+1));
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','committed','operation',operation,'invitation',app_private.invitation_projection(target_id,p_actor));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.guard_invitation_identity(),app_private.require_invitation_runtime(text,uuid,uuid),app_private.invitation_projection(uuid,uuid),
  app_private.invitation_list(text,uuid,uuid,uuid),app_private.invitation_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,
  stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,
  stratum_staff_enrollment,stratum_staff_reconciliation,stratum_members,stratum_invitations;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
