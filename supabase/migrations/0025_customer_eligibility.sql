-- After0024/grants0038, then role0039. Authored 2026-11-10; NOT RUN.
-- Reuses existing eligibility/policy and MFA ledger. Real adult review is external evidence, never a declaration shortcut.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.customer_eligibility ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK(version BETWEEN 1 AND 999999999999999);
CREATE TABLE app_private.customer_eligibility_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  resulting_version bigint NOT NULL CHECK(resulting_version BETWEEN 1 AND 999999999999999),
  operation text NOT NULL CHECK(operation IN('review','revoke')), policy_version text NOT NULL,
  basis text NOT NULL CHECK(basis='reviewed_adult_self'), approved_reference text NOT NULL CHECK(length(approved_reference) BETWEEN 1 AND 200),
  change_reference text NOT NULL CHECK(length(change_reference) BETWEEN 1 AND 200),
  verified_at timestamptz NOT NULL CHECK(isfinite(verified_at)), expires_at timestamptz NOT NULL CHECK(isfinite(expires_at) AND expires_at>verified_at),
  revoked_at timestamptz CHECK(revoked_at IS NULL OR isfinite(revoked_at) AND revoked_at>=verified_at),
  previous_record jsonb CHECK(previous_record IS NULL OR jsonb_typeof(previous_record)='object' AND octet_length(previous_record::text)<=2048),
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(recorded_at)), UNIQUE(user_id,resulting_version)
);
ALTER TABLE app_private.customer_eligibility_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_eligibility_history FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,
  stratum_members,stratum_invitations,stratum_invitation_delivery,stratum_invitation_acceptance,stratum_media,stratum_profiles,stratum_plans,
  stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy,
  stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation,stratum_customer_eligibility;
CREATE TRIGGER eligibility_history_immutable BEFORE UPDATE OR DELETE ON app_private.customer_eligibility_history FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER eligibility_history_no_truncate BEFORE TRUNCATE ON app_private.customer_eligibility_history FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE FUNCTION app_private.guard_customer_eligibility()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP<>'UPDATE' OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Eligibility identity/history retained'; END IF;
  IF NOT isfinite(NEW.verified_at) OR NOT isfinite(NEW.expires_at) OR NEW.expires_at<=NEW.verified_at OR NEW.verified_at>clock_timestamp()
    OR NEW.revoked_at IS NOT NULL AND (NOT isfinite(NEW.revoked_at) OR NEW.revoked_at<NEW.verified_at OR NEW.revoked_at>clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finite reviewed eligibility evidence required'; END IF;
  IF NEW.revoked_at IS NOT NULL THEN
    IF OLD.revoked_at IS NOT NULL OR NEW.policy_version IS DISTINCT FROM OLD.policy_version OR NEW.basis IS DISTINCT FROM OLD.basis
      OR NEW.approved_reference IS DISTINCT FROM OLD.approved_reference OR NEW.verified_at IS DISTINCT FROM OLD.verified_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Revocation preserves original eligibility evidence'; END IF;
  ELSIF NEW.verified_at<=OLD.verified_at OR NEW.approved_reference=OLD.approved_reference THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='New eligibility requires distinct genuine review evidence'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER eligibility_identity_history BEFORE UPDATE OR DELETE ON app_private.customer_eligibility FOR EACH ROW EXECUTE FUNCTION app_private.guard_customer_eligibility();
CREATE TRIGGER eligibility_no_truncate BEFORE TRUNCATE ON app_private.customer_eligibility FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('customers.review_eligibility','membership','member','cofounder',true),('customers.revoke_eligibility','membership','member','cofounder',true);
CREATE FUNCTION app_private.require_customer_eligibility_runtime(p_handle text,p_actor uuid,p_session uuid,p_target uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_customer_eligibility' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_customer_eligibility','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Eligibility capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF p_target IS NULL OR p_target=p_actor OR NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Independent current cofounder review required'; END IF;
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  -- Same lock as existing customer operations serializes onboarding against review/revocation.
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_target::text,0));
  RETURN app_private.require_live_staff_session(p_handle,p_actor,p_session);
END;
$function$;
CREATE FUNCTION app_private.customer_eligibility_projection(p_target uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE policy app_private.customer_policies; target app_private.customer_eligibility; email_value text; observed timestamptz:=clock_timestamp();
BEGIN
  SELECT email INTO email_value FROM app_auth_bridge.users WHERE id=p_target AND email_confirmed_at IS NOT NULL AND isfinite(email_confirmed_at)
    AND email_confirmed_at<=observed AND length(btrim(email)) BETWEEN 3 AND 320 AND (banned_until IS NULL OR banned_until<=observed);
  IF email_value IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact confirmed native identity required'; END IF;
  policy:=app_private.customer_current_policy();
  SELECT * INTO target FROM app_private.customer_eligibility WHERE user_id=p_target FOR UPDATE;
  observed:=clock_timestamp();
  -- Auth can change while policy/eligibility row locks wait; do not expose an earlier confirmation snapshot.
  SELECT email INTO email_value FROM app_auth_bridge.users WHERE id=p_target AND email_confirmed_at IS NOT NULL AND isfinite(email_confirmed_at)
    AND email_confirmed_at<=observed AND length(btrim(email)) BETWEEN 3 AND 320 AND (banned_until IS NULL OR banned_until<=observed);
  IF email_value IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact confirmed native identity required'; END IF;
  RETURN jsonb_build_object('state','eligibility','id',p_target,'email',email_value,'version',COALESCE(target.version,0),'currentPolicyVersion',policy.version,
    'record',CASE WHEN target.user_id IS NULL THEN NULL ELSE jsonb_build_object('policyVersion',target.policy_version,'basis',target.basis,
      'reviewReference',target.approved_reference,'verifiedAt',target.verified_at,'expiresAt',target.expires_at,'revokedAt',target.revoked_at) END,
    'eligible',COALESCE(target.user_id IS NOT NULL AND policy.version IS NOT NULL AND target.policy_version=policy.version AND target.basis=policy.eligibility_mode
      AND isfinite(target.verified_at) AND isfinite(target.expires_at) AND target.verified_at<=observed AND target.expires_at>observed AND target.revoked_at IS NULL,false));
END;
$function$;
CREATE FUNCTION app_private.customer_eligibility_read(p_handle text,p_actor uuid,p_session uuid,p_target uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb;
BEGIN
  PERFORM app_private.require_customer_eligibility_runtime(p_handle,p_actor,p_session,p_target);
  reply:=app_private.customer_eligibility_projection(p_target);
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.customer_eligibility_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.customer_eligibility; policy app_private.customer_policies;
  own_id uuid; expected bigint; operation text; reference_value text; expiry timestamptz; observed timestamptz; verified timestamptz;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048
    OR NOT(p_command ?& ARRAY['kind','id','version','reviewReference']) OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR p_command->>'version' !~ '^(0|[1-9][0-9]{0,14})$' OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact eligibility command required'; END IF;
  operation:=p_command->>'kind'; own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint; reference_value:=p_command->>'reviewReference';
  IF operation NOT IN('review','revoke') OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE operation WHEN 'review' THEN 6 ELSE 4 END)
    OR length(reference_value) NOT BETWEEN 1 AND 200 OR reference_value<>btrim(reference_value) OR reference_value ~ '[[:cntrl:]]' OR expected>=999999999999999 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Genuine bounded eligibility review reference required'; END IF;
  own_session:=app_private.require_customer_eligibility_runtime(p_handle,p_actor,p_session,own_id);
  PERFORM app_private.customer_eligibility_projection(own_id);
  SELECT * INTO target FROM app_private.customer_eligibility WHERE user_id=own_id FOR UPDATE;
  IF expected<>COALESCE(target.version,0) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Eligibility version changed'; END IF;
  policy:=app_private.customer_current_policy(); observed:=clock_timestamp();
  IF operation='review' THEN
    IF jsonb_typeof(p_command->'policyVersion') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'expiresAt') IS DISTINCT FROM 'string'
      OR length(p_command->>'expiresAt')>64 OR policy.version IS NULL OR policy.version IS DISTINCT FROM p_command->>'policyVersion' THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current reviewed policy required'; END IF;
    expiry:=(p_command->>'expiresAt')::timestamptz;
    IF NOT isfinite(expiry) OR expiry<=observed OR target.approved_reference=reference_value
      OR EXISTS(SELECT 1 FROM app_private.customer_eligibility_history WHERE user_id=own_id
        AND (approved_reference=reference_value OR previous_record->>'approved_reference'=reference_value)) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='New genuine review and explicit future expiry required'; END IF;
  ELSIF target.user_id IS NULL OR target.revoked_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Unrevoked eligibility required'; END IF;
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at IS NOT NULL AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own exact review verification required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,CASE operation WHEN 'review' THEN 'customers.review_eligibility' ELSE 'customers.revoke_eligibility' END,
      own_id::text,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  -- Replay/foreign-key locks may wait. Recheck the native clocks and applicable policy immediately before changing eligibility.
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  PERFORM app_private.customer_eligibility_projection(own_id);
  policy:=app_private.customer_current_policy(); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' OR operation='review' AND (expiry<=observed OR policy.version IS DISTINCT FROM p_command->>'policyVersion') THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Eligibility review evidence expired or policy changed'; END IF;
  IF operation='review' THEN
    INSERT INTO app_private.customer_eligibility(user_id,policy_version,basis,approved_reference,verified_at,expires_at,version)
      VALUES(own_id,policy.version,policy.eligibility_mode,reference_value,observed,expiry,expected+1)
      ON CONFLICT(user_id) DO UPDATE SET policy_version=EXCLUDED.policy_version,basis=EXCLUDED.basis,approved_reference=EXCLUDED.approved_reference,
        verified_at=EXCLUDED.verified_at,expires_at=EXCLUDED.expires_at,revoked_at=NULL,version=EXCLUDED.version;
  ELSE UPDATE app_private.customer_eligibility SET revoked_at=observed,version=version+1 WHERE user_id=own_id; END IF;
  INSERT INTO app_private.customer_eligibility_history(user_id,actor_id,resulting_version,operation,policy_version,basis,approved_reference,change_reference,verified_at,expires_at,revoked_at,previous_record,challenge_id)
    SELECT user_id,p_actor,version,operation,policy_version,basis,approved_reference,reference_value,verified_at,expires_at,revoked_at,
      CASE WHEN target.user_id IS NULL THEN NULL ELSE to_jsonb(target) END,p_challenge FROM app_private.customer_eligibility WHERE user_id=own_id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'customer_eligibility.'||operation,own_id,'committed',jsonb_build_object('version',expected+1));
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','committed','operation',operation,'eligibility',app_private.customer_eligibility_projection(own_id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.guard_customer_eligibility(),app_private.require_customer_eligibility_runtime(text,uuid,uuid,uuid),
  app_private.customer_eligibility_projection(uuid),app_private.customer_eligibility_read(text,uuid,uuid,uuid),app_private.customer_eligibility_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_members,stratum_invitations,stratum_invitation_delivery,stratum_invitation_acceptance,
  stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,
  stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation,stratum_customer_eligibility;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
-- Use the established transactional operator-only FK installer; neither runtime role gets Auth privileges.
DO $inherit$ BEGIN
  EXECUTE format('GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I',session_user,session_user);
END; $inherit$;
SELECT app_auth_bridge.require_install_context(true);
ALTER TABLE app_private.customer_eligibility ADD CONSTRAINT customer_eligibility_user_id_fkey FOREIGN KEY(user_id) REFERENCES auth.users(id)
  ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.customer_eligibility_history ADD CONSTRAINT customer_eligibility_history_user_id_fkey FOREIGN KEY(user_id) REFERENCES auth.users(id)
  ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
DO $restore$ BEGIN
  EXECUTE format('GRANT stratum_migrator TO %I WITH INHERIT FALSE GRANTED BY %I',session_user,session_user);
END; $restore$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
