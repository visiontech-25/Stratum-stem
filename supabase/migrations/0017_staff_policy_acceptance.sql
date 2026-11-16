-- Own staff legal acceptance without circular private admission. Authored 2026-11-10; NOT RUN.
-- Forward after inquiry0016 and permissions0023. Original eight/shared admission checks remain unchanged.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.staff_policy_mfa_uses (
  challenge_id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  auth_session_id uuid NOT NULL, factor_id uuid NOT NULL,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  terms_id uuid NOT NULL REFERENCES app_private.legal_documents(id) ON DELETE RESTRICT,
  privacy_id uuid NOT NULL REFERENCES app_private.legal_documents(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(recorded_at))
);
ALTER TABLE app_private.staff_policy_mfa_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.staff_policy_mfa_uses FROM PUBLIC,anon,authenticated,service_role,
  stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,
  stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy;
CREATE TRIGGER staff_policy_mfa_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON app_private.staff_policy_mfa_uses
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();

-- This narrow copy deliberately omits ONLY legal acceptance and private-handle admission.
-- It retains current native AAL2/factor/membership/owner/issuance/revocation checks. No grants to the helper.
CREATE FUNCTION app_private.require_staff_policy_identity(p_actor uuid,p_session uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE observed timestamptz:=clock_timestamp(); own_factor uuid;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_staff_policy' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_staff_policy','MEMBER') OR p_actor IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own staff policy identity required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT f.id INTO own_factor FROM app_auth_bridge.users u JOIN app_auth_bridge.sessions s ON s.user_id=u.id
    JOIN app_auth_bridge.mfa_factors f ON f.id=s.factor_id AND f.user_id=u.id JOIN app_private.profiles p ON p.id=u.id
    WHERE u.id=p_actor AND s.id=p_session AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at<=observed
      AND length(btrim(u.email)) BETWEEN 3 AND 320 AND (u.banned_until IS NULL OR u.banned_until<=observed)
      AND s.aal::text='aal2' AND (s.not_after IS NULL OR s.not_after>observed)
      AND s.created_at IS NOT NULL AND isfinite(s.created_at) AND s.created_at<=observed
      AND f.factor_type::text='totp' AND f.status::text='verified' AND p.is_active
      AND (p.role<>'superuser' OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p.id))
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_auth_session_revocations WHERE user_id=u.id AND auth_session_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_identity_revocations WHERE user_id=u.id AND s.created_at<=auth_sessions_issued_through);
  IF own_factor IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.bootstrap_state b
      JOIN app_private.permanent_owner o ON o.singleton=b.singleton JOIN app_private.profiles p ON p.id=o.owner_id
      WHERE b.singleton AND b.closed AND p.is_active AND p.role='superuser' AND p.membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own staff policy identity unavailable'; END IF;
  RETURN own_factor;
END;
$function$;
CREATE FUNCTION app_private.staff_policy_read(p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE documents jsonb; observed timestamptz; count_documents integer;
BEGIN
  PERFORM app_private.require_staff_policy_identity(p_actor,p_session);
  observed:=clock_timestamp();
  SELECT count(*),COALESCE(jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'version',d.version,'title',d.title,
    'body',d.body,'digest',d.content_digest,'effectiveAt',d.effective_at,'accepted',EXISTS(
      SELECT 1 FROM app_private.legal_acceptances a WHERE a.user_id=p_actor AND a.document_id=d.id
        AND a.accepted_at BETWEEN greatest(d.created_at,d.effective_at) AND observed
        AND a.acceptance_kind=CASE d.kind WHEN 'terms' THEN 'terms' ELSE 'privacy_acknowledgement' END)) ORDER BY d.kind),'[]'::jsonb)
    INTO count_documents,documents FROM app_private.legal_documents d WHERE d.audience='staff' AND d.kind IN('terms','privacy')
      AND d.retired_at IS NULL AND isfinite(d.effective_at) AND d.effective_at<=observed
      AND isfinite(d.created_at) AND d.created_at<=observed;
  IF count_documents<>2 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current reviewed staff documents unavailable'; END IF;
  RETURN jsonb_build_object('state','documents','documents',documents);
END;
$function$;
CREATE FUNCTION app_private.staff_policy_accept(p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_factor uuid; terms app_private.legal_documents; privacy app_private.legal_documents;
  observed timestamptz; digest text;
BEGIN
  own_factor:=app_private.require_staff_policy_identity(p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>1024
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>7
    OR NOT(p_command ?& ARRAY['kind','termsId','termsDigest','privacyId','privacyDigest','termsAccepted','privacyAcknowledged'])
    OR p_command->'kind' IS DISTINCT FROM '"accept"'::jsonb
    OR p_command->'termsAccepted' IS DISTINCT FROM 'true'::jsonb OR p_command->'privacyAcknowledged' IS DISTINCT FROM 'true'::jsonb
    OR jsonb_typeof(p_command->'termsId') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'privacyId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'termsDigest') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'privacyDigest') IS DISTINCT FROM 'string'
    OR p_command->>'termsDigest' !~ '^[a-f0-9]{64}$' OR p_command->>'privacyDigest' !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit exact document acknowledgement required'; END IF;
  SELECT * INTO terms FROM app_private.legal_documents WHERE id=(p_command->>'termsId')::uuid FOR SHARE;
  SELECT * INTO privacy FROM app_private.legal_documents WHERE id=(p_command->>'privacyId')::uuid FOR SHARE;
  observed:=clock_timestamp();
  IF terms.id IS NULL OR privacy.id IS NULL OR terms.audience<>'staff' OR privacy.audience<>'staff'
    OR terms.kind<>'terms' OR privacy.kind<>'privacy' OR terms.retired_at IS NOT NULL OR privacy.retired_at IS NOT NULL
    OR NOT isfinite(terms.effective_at) OR NOT isfinite(privacy.effective_at) OR terms.effective_at>observed OR privacy.effective_at>observed
    OR NOT isfinite(terms.created_at) OR NOT isfinite(privacy.created_at) OR terms.created_at>observed OR privacy.created_at>observed
    OR terms.content_digest IS DISTINCT FROM p_command->>'termsDigest' OR privacy.content_digest IS DISTINCT FROM p_command->>'privacyDigest'
    OR p_factor IS DISTINCT FROM own_factor OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges
      WHERE id=p_challenge AND factor_id=own_factor AND verified_at>observed-interval '60 seconds' AND verified_at<=observed) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current own policy verification required'; END IF;
  digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_policy_mfa_uses(challenge_id,actor_id,auth_session_id,factor_id,command_digest,terms_id,privacy_id)
    VALUES(p_challenge,p_actor,p_session,p_factor,digest,terms.id,privacy.id);
  -- An existing immutable valid acceptance remains evidence; no timestamp/content rewrite.
  INSERT INTO app_private.legal_acceptances(user_id,document_id,acceptance_kind)
    VALUES(p_actor,terms.id,'terms'),(p_actor,privacy.id,'privacy_acknowledgement') ON CONFLICT(user_id,document_id) DO NOTHING;
  -- A malformed preexisting acceptance is not repaired by ignoring a conflict.
  IF EXISTS(SELECT 1 FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
    WHERE a.user_id=p_actor AND d.id IN(terms.id,privacy.id) AND
      (a.accepted_at<greatest(d.created_at,d.effective_at) OR a.accepted_at>clock_timestamp()
       OR a.acceptance_kind<>CASE d.kind WHEN 'terms' THEN 'terms' ELSE 'privacy_acknowledgement' END)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Immutable acceptance unavailable'; END IF;
  INSERT INTO app_private.audit_events(actor_id,operation,outcome,safe_details)
    VALUES(p_actor,'staff_policy.accept','committed',jsonb_build_object('termsId',terms.id,'privacyId',privacy.id));
  RETURN jsonb_build_object('state','accepted','termsId',terms.id,'privacyId',privacy.id);
END;
$function$;
CREATE FUNCTION app_private.guard_staff_policy_challenge_replay()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF EXISTS(SELECT 1 FROM app_private.staff_policy_mfa_uses WHERE challenge_id=NEW.challenge_id)
    OR (TG_TABLE_NAME='staff_policy_mfa_uses' AND (
      EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.faq_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE challenge_id=NEW.challenge_id))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Staff policy verification already consumed'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER staff_policy_replay BEFORE INSERT ON app_private.staff_mfa_verifications FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER media_staff_policy_replay BEFORE INSERT ON app_private.media_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER profile_staff_policy_replay BEFORE INSERT ON app_private.profile_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER plan_staff_policy_replay BEFORE INSERT ON app_private.plan_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER legal_staff_policy_replay BEFORE INSERT ON app_private.legal_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER policy_staff_policy_replay BEFORE INSERT ON app_private.policy_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER faq_staff_policy_replay BEFORE INSERT ON app_private.faq_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER inquiry_staff_policy_replay BEFORE INSERT ON app_private.inquiry_messages FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
CREATE TRIGGER own_staff_policy_replay BEFORE INSERT ON app_private.staff_policy_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_policy_challenge_replay();
REVOKE ALL ON FUNCTION app_private.require_staff_policy_identity(uuid,uuid),app_private.staff_policy_read(uuid,uuid),
  app_private.staff_policy_accept(uuid,uuid,jsonb,uuid,uuid),app_private.guard_staff_policy_challenge_replay()
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,
    stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
