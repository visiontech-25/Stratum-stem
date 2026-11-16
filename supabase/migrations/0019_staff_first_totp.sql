-- Durable first-factor reservation before provider mutation. Authored 2026-11-10; NOT RUN.
-- After staff-policy/staff-legal0017/0018, then permissions0027. No original-eight changes or Auth writes.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.staff_totp_enrollments (
  actor_id uuid PRIMARY KEY REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  id uuid NOT NULL UNIQUE, auth_session_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN('reserved','unverified','verification_attempted','challenged','verified')),
  version integer NOT NULL CHECK(version BETWEEN 1 AND 5), factor_id uuid UNIQUE, challenge_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)), verified_at timestamptz,
  CHECK(version=CASE state WHEN 'reserved' THEN 1 WHEN 'unverified' THEN 2 WHEN 'verification_attempted' THEN 3 WHEN 'challenged' THEN 4 ELSE 5 END),
  CHECK((state='reserved')=(factor_id IS NULL)),
  CHECK((state IN('challenged','verified'))=(challenge_id IS NOT NULL)),
  CHECK((state='verified')=(verified_at IS NOT NULL)),
  CHECK(verified_at IS NULL OR (isfinite(verified_at) AND verified_at>=created_at))
);
ALTER TABLE app_private.staff_totp_enrollments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.staff_totp_enrollments FROM PUBLIC,anon,authenticated,service_role,stratum_admin,
  stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,
  stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment;
CREATE FUNCTION app_private.guard_staff_enrollment_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Enrollment evidence is retained'; END IF;
  IF NEW.version<>OLD.version+1 OR NEW.actor_id IS DISTINCT FROM OLD.actor_id OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.auth_session_id IS DISTINCT FROM OLD.auth_session_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR OLD.factor_id IS NOT NULL AND NEW.factor_id IS DISTINCT FROM OLD.factor_id
    OR OLD.challenge_id IS NOT NULL AND NEW.challenge_id IS DISTINCT FROM OLD.challenge_id
    OR NOT ((OLD.state='reserved' AND NEW.state='unverified') OR (OLD.state='unverified' AND NEW.state='verification_attempted')
      OR (OLD.state='verification_attempted' AND NEW.state='challenged') OR (OLD.state='challenged' AND NEW.state='verified')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Enrollment transition is immutable'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER staff_enrollment_history BEFORE UPDATE OR DELETE ON app_private.staff_totp_enrollments FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_history();
CREATE TRIGGER staff_enrollment_no_truncate BEFORE TRUNCATE ON app_private.staff_totp_enrollments FOR EACH STATEMENT EXECUTE FUNCTION app_private.guard_staff_enrollment_history();

-- Narrow initial identity: fresh original Auth session, active native membership and permanent owner invariant.
-- Deliberately omits private admission and legal acceptance; it grants neither of those prerequisites.
CREATE FUNCTION app_private.require_staff_enrollment_identity(p_actor uuid,p_session uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE observed timestamptz;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_staff_enrollment' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_staff_enrollment','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='First-factor capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1); observed:=clock_timestamp();
  IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.users u JOIN app_auth_bridge.sessions s ON s.user_id=u.id
    JOIN app_private.profiles p ON p.id=u.id WHERE u.id=p_actor AND s.id=p_session
      AND u.email_confirmed_at IS NOT NULL AND isfinite(u.email_confirmed_at) AND u.email_confirmed_at<=observed AND length(btrim(u.email)) BETWEEN 3 AND 320
      AND (u.banned_until IS NULL OR u.banned_until<=observed) AND p.is_active
      AND (p.role<>'superuser' OR EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE owner_id=p.id))
      AND s.aal::text IN('aal1','aal2') AND (s.not_after IS NULL OR (isfinite(s.not_after) AND s.not_after>observed))
      AND s.created_at IS NOT NULL AND isfinite(s.created_at) AND s.created_at<=observed AND s.created_at>observed-interval '10 minutes'
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_auth_session_revocations WHERE user_id=u.id AND auth_session_id=s.id)
      AND NOT EXISTS(SELECT 1 FROM app_private.staff_identity_revocations WHERE user_id=u.id AND s.created_at<=auth_sessions_issued_through))
    OR NOT EXISTS(SELECT 1 FROM app_private.bootstrap_state b JOIN app_private.permanent_owner o ON o.singleton=b.singleton
      JOIN app_private.profiles p ON p.id=o.owner_id WHERE b.singleton AND b.closed AND p.is_active AND p.role='superuser' AND p.membership_kind='cofounder')
    OR EXISTS(SELECT 1 FROM app_private.staff_sessions WHERE user_id=p_actor AND auth_factor_id IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh initial own enrollment identity required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.staff_enrollment_read(p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.staff_totp_enrollments;
BEGIN
  PERFORM app_private.require_staff_enrollment_identity(p_actor,p_session);
  SELECT * INTO target FROM app_private.staff_totp_enrollments WHERE actor_id=p_actor;
  IF target.id IS NULL THEN
    IF EXISTS(SELECT 1 FROM app_auth_bridge.mfa_factors WHERE user_id=p_actor AND (factor_type='totp' OR status='verified')) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Existing factors require controlled recovery'; END IF;
    RETURN jsonb_build_object('state','eligible');
  END IF;
  IF target.auth_session_id IS DISTINCT FROM p_session THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Enrollment session mismatch'; END IF;
  RETURN jsonb_build_object('state','enrollment','id',target.id,'version',target.version,'phase',target.state,'factorId',target.factor_id,'challengeId',target.challenge_id);
END;
$function$;
CREATE FUNCTION app_private.staff_enrollment_change(p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.staff_totp_enrollments; operation text; own_id uuid; observed timestamptz; factor uuid; challenge uuid;
BEGIN
  PERFORM app_private.require_staff_enrollment_identity(p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>1024
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[0-4]$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid enrollment command'; END IF;
  operation:=p_command->>'kind'; own_id:=(p_command->>'id')::uuid;
  IF operation NOT IN('reserve','attach','verify','bind','finish') OR NOT(p_command ?& ARRAY['kind','id','version'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE WHEN operation IN('attach','bind','finish') THEN 4 ELSE 3 END) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid enrollment operation'; END IF;
  SELECT * INTO target FROM app_private.staff_totp_enrollments WHERE actor_id=p_actor FOR UPDATE;
  observed:=clock_timestamp();
  IF operation='reserve' THEN
    IF target.id IS NOT NULL OR p_command->>'version'<>'0' OR EXISTS(SELECT 1 FROM app_auth_bridge.mfa_factors WHERE user_id=p_actor AND (factor_type='totp' OR status='verified')) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='First enrollment cannot repeat'; END IF;
    INSERT INTO app_private.staff_totp_enrollments(actor_id,id,auth_session_id,state,version) VALUES(p_actor,own_id,p_session,'reserved',1);
  ELSE
    IF target.id IS DISTINCT FROM own_id OR target.auth_session_id IS DISTINCT FROM p_session OR target.version<>(p_command->>'version')::integer THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Enrollment scope/version conflict'; END IF;
    IF operation='attach' THEN
      IF target.state<>'reserved' OR jsonb_typeof(p_command->'factorId') IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Enrollment attachment unavailable'; END IF;
      factor:=(p_command->>'factorId')::uuid;
      IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_factors WHERE id=factor AND user_id=p_actor AND factor_type='totp' AND status='unverified')
        OR EXISTS(SELECT 1 FROM app_auth_bridge.mfa_factors WHERE user_id=p_actor AND (factor_type='totp' OR status='verified') AND id<>factor) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact new own factor required'; END IF;
      UPDATE app_private.staff_totp_enrollments SET state='unverified',version=2,factor_id=factor WHERE actor_id=p_actor;
    ELSIF operation='verify' THEN
      IF target.state<>'unverified' OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_factors
        WHERE id=target.factor_id AND user_id=p_actor AND factor_type='totp' AND status='unverified')
        OR EXISTS(SELECT 1 FROM app_auth_bridge.mfa_factors WHERE user_id=p_actor AND (factor_type='totp' OR status='verified') AND id<>target.factor_id) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own first-factor verification unavailable'; END IF;
      UPDATE app_private.staff_totp_enrollments SET state='verification_attempted',version=3 WHERE actor_id=p_actor;
    ELSIF operation='bind' THEN
      IF target.state<>'verification_attempted' OR jsonb_typeof(p_command->'challengeId') IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Challenge attachment unavailable'; END IF;
      challenge:=(p_command->>'challengeId')::uuid;
      IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges c JOIN app_auth_bridge.mfa_factors f ON f.id=c.factor_id
        WHERE c.id=challenge AND c.verified_at IS NULL AND f.id=target.factor_id AND f.user_id=p_actor AND f.factor_type='totp' AND f.status='unverified') THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact own unverified challenge required'; END IF;
      UPDATE app_private.staff_totp_enrollments SET state='challenged',version=4,challenge_id=challenge WHERE actor_id=p_actor;
    ELSE
      IF target.state<>'challenged' OR jsonb_typeof(p_command->'challengeId') IS DISTINCT FROM 'string'
        OR (p_command->>'challengeId')::uuid IS DISTINCT FROM target.challenge_id THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Enrollment settlement unavailable'; END IF;
      IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.sessions s JOIN app_auth_bridge.mfa_factors f ON f.id=s.factor_id AND f.user_id=s.user_id
        JOIN app_auth_bridge.mfa_challenges c ON c.factor_id=f.id WHERE s.id=p_session AND s.user_id=p_actor AND s.aal='aal2'
          AND f.id=target.factor_id AND f.factor_type='totp' AND f.status='verified' AND c.id=target.challenge_id
          AND c.verified_at IS NOT NULL AND isfinite(c.verified_at) AND c.verified_at>=target.created_at
          AND c.verified_at>observed-interval '60 seconds' AND c.verified_at<=observed)
        OR EXISTS(SELECT 1 FROM app_auth_bridge.mfa_factors WHERE user_id=p_actor AND (factor_type='totp' OR status='verified') AND id<>target.factor_id) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Native own-factor acknowledgement required'; END IF;
      UPDATE app_private.staff_totp_enrollments SET state='verified',version=5,verified_at=observed WHERE actor_id=p_actor;
    END IF;
  END IF;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome) VALUES(p_actor,'staff_enrollment.'||operation,own_id,'committed');
  RETURN app_private.staff_enrollment_read(p_actor,p_session);
END;
$function$;
-- Reservation consumes its exact challenge across every sensitive capability, even if provider verification is ambiguous.
CREATE FUNCTION app_private.guard_staff_enrollment_replay()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF TG_TABLE_NAME='staff_totp_enrollments' THEN
    IF NEW.challenge_id IS NULL OR (TG_OP='UPDATE' AND NEW.challenge_id IS NOT DISTINCT FROM OLD.challenge_id) THEN RETURN NEW; END IF;
    IF EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.faq_mfa_uses WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE challenge_id=NEW.challenge_id)
      OR EXISTS(SELECT 1 FROM app_private.staff_policy_mfa_uses WHERE challenge_id=NEW.challenge_id) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Enrollment challenge already consumed'; END IF;
  ELSIF EXISTS(SELECT 1 FROM app_private.staff_totp_enrollments WHERE challenge_id=NEW.challenge_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Enrollment challenge cannot authorize another operation'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER enrollment_replay BEFORE INSERT OR UPDATE ON app_private.staff_totp_enrollments FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER staff_enrollment_replay BEFORE INSERT ON app_private.staff_mfa_verifications FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER media_enrollment_replay BEFORE INSERT ON app_private.media_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER profile_enrollment_replay BEFORE INSERT ON app_private.profile_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER plan_enrollment_replay BEFORE INSERT ON app_private.plan_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER legal_enrollment_replay BEFORE INSERT ON app_private.legal_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER policy_enrollment_replay BEFORE INSERT ON app_private.policy_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER faq_enrollment_replay BEFORE INSERT ON app_private.faq_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER inquiry_enrollment_replay BEFORE INSERT ON app_private.inquiry_messages FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
CREATE TRIGGER policy_acceptance_enrollment_replay BEFORE INSERT ON app_private.staff_policy_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_staff_enrollment_replay();
REVOKE ALL ON FUNCTION app_private.guard_staff_enrollment_history(),app_private.guard_staff_enrollment_replay(),app_private.require_staff_enrollment_identity(uuid,uuid),
  app_private.staff_enrollment_read(uuid,uuid),app_private.staff_enrollment_change(uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,
    stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
