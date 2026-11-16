-- After invitation0022/grants0034 and role0035. Authored 2026-11-10; NOT RUN.
-- One explicit fresh-TOTP authorization, then durable claim before network; no automatic queue draining.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.staff_invitations
  DROP CONSTRAINT staff_invitations_delivery_state_check,
  ADD CONSTRAINT invitation_delivery_state CHECK(delivery_state IN('unavailable','queued','attempted_unknown','provider_accepted','provider_delivered','failed','bounced','complained')),
  DROP CONSTRAINT invitation_delivery_attempt,
  ADD CONSTRAINT invitation_delivery_attempt CHECK(
    (delivery_state IN('unavailable','queued') AND delivery_attempt_id IS NULL AND delivery_attempted_at IS NULL AND delivery_provider_id IS NULL)
    OR (delivery_state NOT IN('unavailable','queued') AND delivery_attempt_id IS NOT NULL AND delivery_attempted_at IS NOT NULL)),
  ADD COLUMN token_version bigint,
  ADD COLUMN delivery_authorization_handle text REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  ADD COLUMN delivery_authorization_challenge uuid UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  ADD COLUMN delivery_authorized_until timestamptz CHECK(delivery_authorized_until IS NULL OR isfinite(delivery_authorized_until)),
  ADD COLUMN delivery_events jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(delivery_events)='array' AND jsonb_array_length(delivery_events)<=128 AND octet_length(delivery_events::text)<=65536);
CREATE OR REPLACE FUNCTION app_private.guard_invitation_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE rotated boolean; old_rank integer; new_rank integer;
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation evidence is retained'; END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.intended_email IS DISTINCT FROM OLD.intended_email
    OR NEW.intended_user_id IS DISTINCT FROM OLD.intended_user_id OR NEW.target_kind IS DISTINCT FROM OLD.target_kind
    OR NEW.proposed_role IS DISTINCT FROM OLD.proposed_role OR NEW.proposed_sections IS DISTINCT FROM OLD.proposed_sections
    OR NEW.inviter_id IS DISTINCT FROM OLD.inviter_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.version NOT IN(OLD.version,OLD.version+1)
    OR OLD.state<>'pending' AND (NEW.state IS DISTINCT FROM OLD.state OR NEW.version<>OLD.version)
    OR NEW.state IS DISTINCT FROM OLD.state AND (OLD.state<>'pending' OR NEW.version<>OLD.version+1)
    OR (NEW.accepted_by IS DISTINCT FROM OLD.accepted_by OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at)
      AND NOT(OLD.state='pending' AND NEW.state='accepted' AND NEW.accepted_by=OLD.intended_user_id AND NEW.accepted_at IS NOT NULL AND isfinite(NEW.accepted_at)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Protected invitation lifecycle is immutable'; END IF;
  rotated:=NEW.token_digest IS DISTINCT FROM OLD.token_digest;
  IF rotated THEN
    IF OLD.state<>'pending' OR NEW.state<>'pending' OR NEW.version<>OLD.version+1 OR OLD.delivery_state='attempted_unknown'
      OR NEW.token_version<>NEW.version OR NEW.token_envelope IS NOT DISTINCT FROM OLD.token_envelope
      OR NEW.delivery_state<>'queued' OR NEW.delivery_attempt_id IS NOT NULL OR NEW.delivery_authorization_handle IS NOT NULL
      OR NEW.delivery_authorization_challenge IS NOT NULL OR NEW.delivery_authorized_until IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invalid invitation token rotation'; END IF;
  ELSE
    IF NEW.token_envelope IS DISTINCT FROM OLD.token_envelope
      OR NEW.token_version IS DISTINCT FROM OLD.token_version AND NOT(OLD.token_version IS NULL AND NEW.token_version=OLD.version AND current_setting('role')='stratum_migrator')
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation token scope is immutable'; END IF;
    old_rank:=CASE OLD.delivery_state WHEN 'unavailable' THEN 0 WHEN 'queued' THEN 1 WHEN 'attempted_unknown' THEN 2 WHEN 'provider_accepted' THEN 3 WHEN 'provider_delivered' THEN 4 WHEN 'failed' THEN 5 WHEN 'bounced' THEN 6 ELSE 7 END;
    new_rank:=CASE NEW.delivery_state WHEN 'unavailable' THEN 0 WHEN 'queued' THEN 1 WHEN 'attempted_unknown' THEN 2 WHEN 'provider_accepted' THEN 3 WHEN 'provider_delivered' THEN 4 WHEN 'failed' THEN 5 WHEN 'bounced' THEN 6 ELSE 7 END;
    IF new_rank<old_rank THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation delivery state cannot regress'; END IF;
    IF OLD.delivery_attempt_id IS NOT NULL AND (NEW.delivery_attempt_id IS DISTINCT FROM OLD.delivery_attempt_id
      OR NEW.delivery_attempted_at IS DISTINCT FROM OLD.delivery_attempted_at) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation attempt is retained'; END IF;
    IF OLD.delivery_provider_id IS NOT NULL AND NEW.delivery_provider_id IS DISTINCT FROM OLD.delivery_provider_id THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation provider binding is immutable'; END IF;
    IF OLD.delivery_authorization_challenge IS NOT NULL AND (NEW.delivery_authorization_challenge IS DISTINCT FROM OLD.delivery_authorization_challenge
      OR NEW.delivery_authorization_handle IS DISTINCT FROM OLD.delivery_authorization_handle OR NEW.delivery_authorized_until IS DISTINCT FROM OLD.delivery_authorized_until) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation delivery authorization is retained'; END IF;
  END IF;
  IF jsonb_array_length(NEW.delivery_events)<jsonb_array_length(OLD.delivery_events)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(OLD.delivery_events) WITH ORDINALITY e(value,position)
      WHERE NEW.delivery_events->(position::integer-1) IS DISTINCT FROM value) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation delivery evidence is append only'; END IF;
  RETURN NEW;
END;
$function$;

-- Only the installing migrator may backfill token generation for retained pre-delivery lifecycle rows.
ALTER TABLE app_private.staff_invitations
  ADD CONSTRAINT invitation_delivery_authorization CHECK(
    (delivery_authorization_handle IS NULL AND delivery_authorization_challenge IS NULL AND delivery_authorized_until IS NULL)
    OR (delivery_authorization_handle IS NOT NULL AND delivery_authorization_challenge IS NOT NULL AND delivery_authorized_until IS NOT NULL));
UPDATE app_private.staff_invitations SET token_version=version;
ALTER TABLE app_private.staff_invitations ALTER COLUMN token_version SET NOT NULL;
ALTER TABLE app_private.staff_invitations ADD CONSTRAINT invitation_token_version CHECK(token_version>0 AND token_version<=version);
ALTER TABLE app_private.staff_invitation_history DROP CONSTRAINT staff_invitation_history_operation_check;
ALTER TABLE app_private.staff_invitation_history ADD CONSTRAINT invitation_history_operation CHECK(operation IN('create','resend','revoke','accept','deliver'));
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('members.deliver_invitation','membership','invitation','membership',true);

-- Directory flags are presentation only; fixed mutations repeat all current authority checks.
CREATE OR REPLACE FUNCTION app_private.invitation_projection(p_id uuid,p_actor uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',i.id,'intendedUserId',i.intended_user_id,'email',i.intended_email,'targetKind',i.target_kind,
    'role',i.proposed_role,'sections',i.proposed_sections,'state',i.state,'version',i.version,'expiresAt',i.expires_at,'delivery',i.delivery_state,
    'manageable',i.state='pending' AND (i.target_kind='staff' OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor)),
    'deliverable',i.state='pending' AND i.delivery_state='queued' AND i.delivery_authorization_challenge IS NULL
      AND i.expires_at>statement_timestamp() AND (i.target_kind='staff' OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor))
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(i.delivery_events) e(value) WHERE value->>'kind' IN('failed','bounced','complained')))
  FROM app_private.staff_invitations i WHERE i.id=p_id;
$function$;

-- Preserve the earlier fixed lifecycle implementation on disk and as a non-entrypoint helper.
ALTER FUNCTION app_private.invitation_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO invitation_change_core;
CREATE FUNCTION app_private.invitation_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.staff_invitations; observed timestamptz; verified timestamptz; reply jsonb;
BEGIN
  own_session:=app_private.require_invitation_runtime(p_handle,p_actor,p_session);
  IF p_command->>'kind' IS DISTINCT FROM 'deliver' THEN
    -- Rotation must clear an earlier consumed authorization and bind the envelope to the resulting token version.
    IF p_command->>'kind'='resend' AND EXISTS(SELECT 1 FROM app_private.staff_invitations i CROSS JOIN LATERAL jsonb_array_elements(i.delivery_events) e(value)
      WHERE i.id=(p_command->>'id')::uuid AND value->>'kind' IN('failed','bounced','complained')) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Negative invitation delivery evidence suppresses rotation'; END IF;
    RETURN app_private.invitation_change_core(p_handle,p_actor,p_session,p_command,p_challenge,p_factor);
  END IF;
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR NOT(p_command ?& ARRAY['kind','id','version'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid invitation delivery command'; END IF;
  SELECT * INTO target FROM app_private.staff_invitations WHERE id=(p_command->>'id')::uuid FOR UPDATE;
  observed:=clock_timestamp();
  IF target.id IS NULL OR target.state<>'pending' OR target.version<>(p_command->>'version')::bigint OR target.version>=999999999999999
    OR target.delivery_state<>'queued' OR target.delivery_authorization_challenge IS NOT NULL OR target.expires_at<=observed
    OR target.token_envelope IS NULL OR jsonb_array_length(target.delivery_events)>125
    OR target.target_kind='cofounder' AND NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor)
    OR NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=target.inviter_id AND is_active AND membership_kind='cofounder')
    OR target.target_kind='cofounder' AND NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=target.inviter_id)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(target.delivery_events) e(value) WHERE value->>'kind' IN('failed','bounced','complained')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation delivery authority unavailable'; END IF;
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at IS NOT NULL AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own delivery verification required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'members.deliver_invitation',target.id::text,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  UPDATE app_private.staff_invitations SET version=version+1,delivery_authorization_handle=p_handle,
    delivery_authorization_challenge=p_challenge,delivery_authorized_until=least(expires_at,observed+interval '60 seconds') WHERE id=target.id;
  INSERT INTO app_private.staff_invitation_history(invitation_id,version,actor_id,operation,token_digest,state,intended_user_id,target_kind,proposed_role,proposed_sections,expires_at,challenge_id)
    SELECT id,version,p_actor,'deliver',token_digest,state,intended_user_id,target_kind,proposed_role,proposed_sections,expires_at,p_challenge FROM app_private.staff_invitations WHERE id=target.id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'invitations.deliver',target.id,'committed',jsonb_build_object('version',target.version+1));
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','committed','operation','deliver','invitation',app_private.invitation_projection(target.id,p_actor));
END;
$function$;
-- Set token-version/reset consumed authorization inside the same core rotation UPDATE, before the identity guard checks it.
CREATE FUNCTION app_private.prepare_invitation_rotation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF NEW.token_digest IS DISTINCT FROM OLD.token_digest THEN
    NEW.token_version:=NEW.version; NEW.delivery_authorization_handle:=NULL;
    NEW.delivery_authorization_challenge:=NULL; NEW.delivery_authorized_until:=NULL;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER invitation_00_rotation BEFORE UPDATE ON app_private.staff_invitations FOR EACH ROW EXECUTE FUNCTION app_private.prepare_invitation_rotation();
ALTER TABLE app_private.staff_invitations ALTER COLUMN token_version SET DEFAULT 1;

CREATE FUNCTION app_private.invitation_delivery_claim(p_id uuid,p_version bigint,p_attempt uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.staff_invitations; delivery_authorization app_private.staff_mfa_verifications; observed timestamptz;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_invitation_delivery' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_invitation_delivery','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed invitation delivery capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT * INTO target FROM app_private.staff_invitations WHERE id=p_id FOR UPDATE; observed:=clock_timestamp();
  SELECT * INTO delivery_authorization FROM app_private.staff_mfa_verifications WHERE challenge_id=target.delivery_authorization_challenge;
  IF p_attempt IS NULL OR target.id IS NULL OR target.version<>p_version OR target.state<>'pending' OR target.delivery_state<>'queued'
    OR target.delivery_authorized_until IS NULL OR target.delivery_authorized_until<=observed OR target.expires_at<=observed
    OR delivery_authorization.operation IS DISTINCT FROM 'members.deliver_invitation' OR delivery_authorization.target_key IS DISTINCT FROM target.id::text
    OR delivery_authorization.session_digest IS DISTINCT FROM target.delivery_authorization_handle
    OR jsonb_array_length(target.delivery_events)>125 OR target.token_envelope IS NULL
    OR NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=target.inviter_id AND is_active AND membership_kind='cofounder')
    OR target.target_kind='cofounder' AND NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id IN(target.inviter_id) AND owner_id=delivery_authorization.user_id)
    OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=target.intended_user_id)
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.users WHERE id=target.intended_user_id AND lower(btrim(email))=target.intended_email
      AND email_confirmed_at IS NOT NULL AND isfinite(email_confirmed_at) AND email_confirmed_at<=observed AND (banned_until IS NULL OR banned_until<=observed))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(target.delivery_events) e(value) WHERE value->>'kind' IN('failed','bounced','complained')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current one-shot invitation authorization required'; END IF;
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=delivery_authorization.session_digest FOR UPDATE;
  PERFORM app_private.require_live_staff_session(delivery_authorization.session_digest,delivery_authorization.user_id,delivery_authorization.auth_session_id);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=delivery_authorization.user_id AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current delivery cofounder required'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.staff_invitations i CROSS JOIN LATERAL jsonb_array_elements(i.delivery_events) e(value) WHERE value->>'attemptId'=p_attempt::text) THEN
    RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='Invitation attempt already retained'; END IF;
  UPDATE app_private.staff_invitations SET delivery_state='attempted_unknown',delivery_attempt_id=p_attempt,delivery_attempted_at=observed,
    delivery_events=delivery_events||jsonb_build_array(jsonb_build_object('kind','attempted','attemptId',p_attempt,'tokenVersion',token_version,'occurredAt',observed)) WHERE id=p_id;
  RETURN jsonb_build_object('state','claimed','id',target.id,'version',target.version,'tokenVersion',target.token_version,
    'attemptId',p_attempt,'email',target.intended_email,'tokenDigest',target.token_digest,'tokenEnvelope',target.token_envelope);
END;
$function$;
CREATE FUNCTION app_private.invitation_delivery_evidence(p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.staff_invitations; item jsonb; attempt jsonb; existing_event jsonb; occurred timestamptz; attempt_id uuid; provider_id uuid; kind_value text; projected text;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_invitation_delivery' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_invitation_delivery','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed invitation evidence capability required'; END IF;
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR NOT(p_command ?& ARRAY['id','attemptId','providerId','eventId','kind','occurredAt'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>6 OR octet_length(p_command::text)>2048
    OR EXISTS(SELECT 1 FROM jsonb_each(p_command) e(key,value) WHERE jsonb_typeof(value) IS DISTINCT FROM 'string')
    OR p_command->>'eventId' !~ '^[A-Za-z0-9_/-]{1,200}$' OR p_command->>'kind' NOT IN('provider_accepted','provider_delivered','failed','bounced','complained') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid invitation evidence'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT * INTO target FROM app_private.staff_invitations WHERE id=(p_command->>'id')::uuid FOR UPDATE;
  attempt_id:=(p_command->>'attemptId')::uuid; provider_id:=(p_command->>'providerId')::uuid; occurred:=(p_command->>'occurredAt')::timestamptz; kind_value:=p_command->>'kind';
  SELECT value INTO attempt FROM jsonb_array_elements(target.delivery_events) e(value) WHERE value->>'kind'='attempted' AND value->>'attemptId'=attempt_id::text;
  IF target.id IS NULL OR attempt IS NULL OR NOT isfinite(occurred) OR occurred>clock_timestamp()+interval '60 seconds'
    OR occurred<(attempt->>'occurredAt')::timestamptz-interval '60 seconds'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(target.delivery_events) e(value) WHERE value->>'attemptId'=attempt_id::text
      AND value ? 'providerId' AND value->>'providerId'<>provider_id::text)
    OR EXISTS(SELECT 1 FROM app_private.staff_invitations i CROSS JOIN LATERAL jsonb_array_elements(i.delivery_events) e(value)
      WHERE value->>'providerId'=provider_id::text AND (i.id<>target.id OR value->>'attemptId'<>attempt_id::text)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invitation evidence scope unavailable'; END IF;
  SELECT value INTO existing_event FROM app_private.staff_invitations i CROSS JOIN LATERAL jsonb_array_elements(i.delivery_events) e(value) WHERE value->>'eventId'=p_command->>'eventId';
  item:=p_command-'id';
  IF existing_event IS NOT NULL THEN
    IF existing_event IS DISTINCT FROM item OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(target.delivery_events) e(value) WHERE value=existing_event) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Conflicting invitation event'; END IF;
  ELSE
    IF jsonb_array_length(target.delivery_events)>=128 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Invitation evidence bound reached'; END IF;
    UPDATE app_private.staff_invitations SET delivery_events=delivery_events||jsonb_build_array(item) WHERE id=target.id;
  END IF;
  IF target.delivery_attempt_id=attempt_id THEN
    SELECT value->>'kind' INTO projected FROM jsonb_array_elements((SELECT delivery_events FROM app_private.staff_invitations WHERE id=target.id)) e(value)
      WHERE value->>'attemptId'=attempt_id::text AND value->>'kind'<>'attempted'
      ORDER BY CASE value->>'kind' WHEN 'complained' THEN 5 WHEN 'bounced' THEN 4 WHEN 'failed' THEN 3 WHEN 'provider_delivered' THEN 2 ELSE 1 END DESC LIMIT 1;
    UPDATE app_private.staff_invitations SET delivery_provider_id=provider_id,delivery_state=projected WHERE id=target.id;
  END IF;
  RETURN jsonb_build_object('state','evidence_recorded','id',target.id,'attemptId',attempt_id,'delivery',(SELECT delivery_state FROM app_private.staff_invitations WHERE id=target.id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.invitation_change_core(text,uuid,uuid,jsonb,uuid,uuid),app_private.invitation_change(text,uuid,uuid,jsonb,uuid,uuid),
  app_private.prepare_invitation_rotation(),app_private.invitation_delivery_claim(uuid,bigint,uuid),app_private.invitation_delivery_evidence(jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_members,stratum_invitations,stratum_invitation_delivery,
    stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,
    stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation;
GRANT EXECUTE ON FUNCTION app_private.invitation_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_invitations;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
