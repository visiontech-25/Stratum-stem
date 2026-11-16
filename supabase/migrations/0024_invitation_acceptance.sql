-- After0023/grants0036 and acceptance role0037. Authored 2026-11-10; NOT RUN.
-- Exact pending UUID may enroll own TOTP without premature profile/membership activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE FUNCTION app_private.require_pending_invitation_identity(p_actor uuid,p_session uuid,p_id uuid,p_digest text)
RETURNS app_private.staff_invitations LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.staff_invitations; observed timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1); observed:=clock_timestamp();
  SELECT * INTO target FROM app_private.staff_invitations i WHERE i.id=p_id AND i.intended_user_id=p_actor FOR UPDATE;
  IF p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$' OR target.id IS NULL OR target.token_digest IS DISTINCT FROM p_digest
    OR target.state<>'pending' OR NOT isfinite(target.created_at) OR NOT isfinite(target.expires_at) OR target.created_at>observed OR target.expires_at<=observed
    OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor)
    OR NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=target.inviter_id AND is_active AND membership_kind='cofounder')
    OR target.target_kind='cofounder' AND NOT EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=target.inviter_id)
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.users u JOIN app_auth_bridge.sessions s ON s.user_id=u.id WHERE u.id=p_actor AND s.id=p_session
      AND lower(btrim(u.email))=target.intended_email AND u.email_confirmed_at IS NOT NULL AND isfinite(u.email_confirmed_at) AND u.email_confirmed_at<=observed
      AND length(btrim(u.email)) BETWEEN 3 AND 320 AND (u.banned_until IS NULL OR u.banned_until<=observed) AND s.aal IN('aal1','aal2')
      AND s.created_at IS NOT NULL AND isfinite(s.created_at) AND s.created_at<=observed
      AND (s.not_after IS NULL OR isfinite(s.not_after) AND s.not_after>observed)
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_auth_session_revocations WHERE user_id=u.id AND auth_session_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_identity_revocations WHERE user_id=u.id AND s.created_at<=auth_sessions_issued_through))
    OR NOT EXISTS(SELECT 1 FROM app_private.bootstrap_state b JOIN app_private.permanent_owner o ON o.singleton=b.singleton
      JOIN app_private.profiles p ON p.id=o.owner_id WHERE b.singleton AND b.closed AND p.is_active AND p.role='superuser' AND p.membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact pending intended identity required'; END IF;
  RETURN target;
END;
$function$;
-- FK replacement keeps Auth identity retention without requiring a staff profile before setup.
ALTER TABLE app_private.staff_totp_enrollments DROP CONSTRAINT staff_totp_enrollments_actor_id_fkey;
CREATE OR REPLACE FUNCTION app_private.require_staff_enrollment_identity(p_actor uuid,p_session uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE observed timestamptz; invitation app_private.staff_invitations;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_staff_enrollment' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_staff_enrollment','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Initial own enrollment capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1); observed:=clock_timestamp();
  IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.users u JOIN app_auth_bridge.sessions s ON s.user_id=u.id WHERE u.id=p_actor AND s.id=p_session
      AND u.email_confirmed_at IS NOT NULL AND isfinite(u.email_confirmed_at) AND u.email_confirmed_at<=observed
      AND length(btrim(u.email)) BETWEEN 3 AND 320 AND (u.banned_until IS NULL OR u.banned_until<=observed) AND s.aal IN('aal1','aal2')
      AND s.created_at IS NOT NULL AND isfinite(s.created_at) AND s.created_at<=observed AND s.created_at>observed-interval '10 minutes'
      AND (s.not_after IS NULL OR isfinite(s.not_after) AND s.not_after>observed)
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_auth_session_revocations WHERE user_id=u.id AND auth_session_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_identity_revocations WHERE user_id=u.id AND s.created_at<=auth_sessions_issued_through))
    OR EXISTS(SELECT 1 FROM app_private.staff_sessions WHERE user_id=p_actor AND auth_factor_id IS NOT NULL)
    OR NOT EXISTS(SELECT 1 FROM app_private.bootstrap_state b JOIN app_private.permanent_owner o ON o.singleton=b.singleton
      JOIN app_private.profiles p ON p.id=o.owner_id WHERE b.singleton AND b.closed AND p.is_active AND p.role='superuser' AND p.membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh initial native identity required'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active
    AND (role<>'superuser' OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p_actor))) THEN RETURN; END IF;
  SELECT i.* INTO invitation FROM app_private.staff_invitations i JOIN app_auth_bridge.users u ON u.id=i.intended_user_id
    WHERE i.intended_user_id=p_actor AND i.state='pending' AND i.intended_email=lower(btrim(u.email));
  PERFORM app_private.require_pending_invitation_identity(p_actor,p_session,invitation.id,invitation.token_digest);
  -- Own identity plus a native authorized pending invitation permits only initial own-factor setup, not documents/membership/admission.
END;
$function$;
CREATE FUNCTION app_private.invitation_acceptance_read(p_actor uuid,p_session uuid,p_id uuid,p_digest text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.staff_invitations; documents jsonb; observed timestamptz; document_count integer;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_invitation_acceptance' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_invitation_acceptance','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own invitation acceptance capability required'; END IF;
  target:=app_private.require_pending_invitation_identity(p_actor,p_session,p_id,p_digest); observed:=clock_timestamp();
  SELECT count(*),jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'version',d.version,'title',d.title,'body',d.body,
    'digest',d.content_digest,'effectiveAt',d.effective_at,'accepted',false) ORDER BY d.kind) INTO document_count,documents
    FROM app_private.legal_documents d WHERE d.audience='staff' AND d.kind IN('terms','privacy') AND d.retired_at IS NULL
      AND isfinite(d.created_at) AND isfinite(d.effective_at) AND d.created_at<=observed AND d.effective_at<=observed;
  IF document_count<>2 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current reviewed staff documents required'; END IF;
  RETURN jsonb_build_object('state','review','id',target.id,'version',target.version,'targetKind',target.target_kind,
    'role',target.proposed_role,'sections',target.proposed_sections,'expiresAt',target.expires_at,'documents',documents,
    'aal2',EXISTS(SELECT 1 FROM app_auth_bridge.sessions s JOIN app_auth_bridge.mfa_factors f ON f.id=s.factor_id AND f.user_id=s.user_id
      WHERE s.id=p_session AND s.user_id=p_actor AND s.aal='aal2' AND f.factor_type='totp' AND f.status='verified'));
END;
$function$;
CREATE FUNCTION app_private.invitation_acceptance_change(p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.staff_invitations; terms app_private.legal_documents; privacy app_private.legal_documents; observed timestamptz; verified timestamptz;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_invitation_acceptance' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_invitation_acceptance','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own invitation acceptance capability required'; END IF;
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>10
    OR NOT(p_command ?& ARRAY['kind','id','version','tokenDigest','termsId','termsDigest','privacyId','privacyDigest','termsAccepted','privacyAcknowledged'])
    OR p_command->'kind' IS DISTINCT FROM '"accept"'::jsonb OR p_command->'termsAccepted' IS DISTINCT FROM 'true'::jsonb OR p_command->'privacyAcknowledged' IS DISTINCT FROM 'true'::jsonb
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$'
    OR EXISTS(SELECT 1 FROM jsonb_each(p_command) e(key,value) WHERE key NOT IN('version','termsAccepted','privacyAcknowledged') AND jsonb_typeof(value) IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact explicit acceptance command required'; END IF;
  target:=app_private.require_pending_invitation_identity(p_actor,p_session,(p_command->>'id')::uuid,p_command->>'tokenDigest');
  IF target.version<>(p_command->>'version')::bigint OR target.version>=999999999999999 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Invitation version changed'; END IF;
  SELECT * INTO terms FROM app_private.legal_documents WHERE id=(p_command->>'termsId')::uuid FOR SHARE;
  SELECT * INTO privacy FROM app_private.legal_documents WHERE id=(p_command->>'privacyId')::uuid FOR SHARE; observed:=clock_timestamp();
  IF terms.id IS NULL OR privacy.id IS NULL OR terms.kind<>'terms' OR privacy.kind<>'privacy' OR terms.audience<>'staff' OR privacy.audience<>'staff'
    OR terms.retired_at IS NOT NULL OR privacy.retired_at IS NOT NULL OR terms.content_digest IS DISTINCT FROM p_command->>'termsDigest' OR privacy.content_digest IS DISTINCT FROM p_command->>'privacyDigest'
    OR NOT isfinite(terms.created_at) OR NOT isfinite(privacy.created_at) OR NOT isfinite(terms.effective_at) OR NOT isfinite(privacy.effective_at)
    OR terms.created_at>observed OR privacy.created_at>observed OR terms.effective_at>observed OR privacy.effective_at>observed
    OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.sessions s JOIN app_auth_bridge.mfa_factors f ON f.id=s.factor_id AND f.user_id=s.user_id
      WHERE s.id=p_session AND s.user_id=p_actor AND s.aal='aal2' AND f.id=p_factor AND f.factor_type='totp' AND f.status='verified') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact current documents and own native AAL2 factor required'; END IF;
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at IS NOT NULL AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh exact acceptance verification required'; END IF;
  -- Recheck expiry/native session after document/factor locks, immediately before any activation.
  PERFORM app_private.require_pending_invitation_identity(p_actor,p_session,target.id,p_command->>'tokenDigest');
  -- Profile, grants, acceptance, replay ledger and invitation consumption are one transaction, never externally visible while incomplete.
  INSERT INTO app_private.profiles(id,email,membership_kind,role,is_active) VALUES(p_actor,target.intended_email,target.target_kind,target.proposed_role,true);
  INSERT INTO app_private.member_permissions(user_id,section) SELECT p_actor,value FROM unnest(target.proposed_sections) e(value);
  INSERT INTO app_private.staff_policy_mfa_uses(challenge_id,actor_id,auth_session_id,factor_id,command_digest,terms_id,privacy_id)
    VALUES(p_challenge,p_actor,p_session,p_factor,encode(sha256(convert_to(p_command::text,'UTF8')),'hex'),terms.id,privacy.id);
  INSERT INTO app_private.legal_acceptances(user_id,document_id,acceptance_kind) VALUES(p_actor,terms.id,'terms'),(p_actor,privacy.id,'privacy_acknowledgement')
    ON CONFLICT(user_id,document_id) DO NOTHING;
  IF EXISTS(SELECT 1 FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id WHERE a.user_id=p_actor AND d.id IN(terms.id,privacy.id)
    AND (NOT isfinite(a.accepted_at) OR a.accepted_at<greatest(d.created_at,d.effective_at) OR a.accepted_at>clock_timestamp()
      OR a.acceptance_kind<>CASE d.kind WHEN 'terms' THEN 'terms' ELSE 'privacy_acknowledgement' END)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Existing immutable legal evidence invalid'; END IF;
  UPDATE app_private.staff_invitations SET state='accepted',version=version+1,accepted_by=p_actor,accepted_at=clock_timestamp() WHERE id=target.id;
  INSERT INTO app_private.staff_invitation_history(invitation_id,version,actor_id,operation,token_digest,state,intended_user_id,target_kind,proposed_role,proposed_sections,expires_at)
    SELECT id,version,p_actor,'accept',token_digest,state,intended_user_id,target_kind,proposed_role,proposed_sections,expires_at FROM app_private.staff_invitations WHERE id=target.id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details) VALUES(p_actor,'invitations.accept',target.id,'committed',jsonb_build_object('version',target.version+1));
  RETURN jsonb_build_object('state','accepted','id',target.id,'version',target.version+1,'memberId',p_actor,'targetKind',target.target_kind,'role',target.proposed_role,'sections',target.proposed_sections,
    'termsId',terms.id,'privacyId',privacy.id);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_pending_invitation_identity(uuid,uuid,uuid,text),app_private.invitation_acceptance_read(uuid,uuid,uuid,text),
  app_private.invitation_acceptance_change(uuid,uuid,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_members,stratum_invitations,
  stratum_invitation_delivery,stratum_invitation_acceptance,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,
  stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
DO $inherit$ BEGIN
  EXECUTE format('GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I',session_user,session_user);
END; $inherit$;
SELECT app_auth_bridge.require_install_context(true);
ALTER TABLE app_private.staff_totp_enrollments ADD CONSTRAINT staff_totp_enrollments_actor_id_fkey FOREIGN KEY(actor_id) REFERENCES auth.users(id)
  ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
DO $restore$ BEGIN
  EXECUTE format('GRANT stratum_migrator TO %I WITH INHERIT FALSE GRANTED BY %I',session_user,session_user);
END; $restore$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
