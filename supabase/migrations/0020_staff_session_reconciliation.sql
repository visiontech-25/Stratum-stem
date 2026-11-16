-- After0019/grants0028, then role0029. Authored 2026-11-10; NOT RUN.
-- Reuses existing revocation writers/history; no replacement handle, Auth writes or duplicate recovery store.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE FUNCTION app_private.require_staff_reconciliation_identity(p_actor uuid,p_session uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE observed timestamptz;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_staff_reconciliation' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_staff_reconciliation','MEMBER') OR p_actor IS NULL OR p_session IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own reconciliation capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1); observed:=clock_timestamp();
  -- Revoked/deactivated/stale private access cannot block a narrow own-session denial.
  -- This helper grants no operational admission, legal read, membership or factor changes.
  IF NOT EXISTS(SELECT 1 FROM app_auth_bridge.users u JOIN app_auth_bridge.sessions s ON s.user_id=u.id
    JOIN app_private.profiles p ON p.id=u.id WHERE u.id=p_actor AND s.id=p_session
      AND u.email_confirmed_at IS NOT NULL AND isfinite(u.email_confirmed_at) AND u.email_confirmed_at<=observed
      AND length(btrim(u.email)) BETWEEN 3 AND 320 AND (u.banned_until IS NULL OR u.banned_until<=observed)
      AND s.aal::text IN('aal1','aal2') AND s.created_at IS NOT NULL AND isfinite(s.created_at) AND s.created_at<=observed
      AND (s.not_after IS NULL OR (isfinite(s.not_after) AND s.not_after>observed)))
    OR NOT EXISTS(SELECT 1 FROM app_private.bootstrap_state b JOIN app_private.permanent_owner o ON o.singleton=b.singleton
      JOIN app_private.profiles p ON p.id=o.owner_id WHERE b.singleton AND b.closed AND p.is_active AND p.role='superuser' AND p.membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own native staff identity required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.staff_reconciliation_read(p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE revoked boolean; retained boolean;
BEGIN
  PERFORM app_private.require_staff_reconciliation_identity(p_actor,p_session);
  SELECT EXISTS(SELECT 1 FROM app_private.staff_sessions WHERE user_id=p_actor AND auth_session_id=p_session AND auth_factor_id IS NOT NULL) INTO retained;
  SELECT EXISTS(SELECT 1 FROM app_private.staff_auth_session_revocations WHERE user_id=p_actor AND auth_session_id=p_session)
    OR EXISTS(SELECT 1 FROM app_private.staff_identity_revocations r JOIN app_auth_bridge.sessions s ON s.user_id=r.user_id
      WHERE s.id=p_session AND s.user_id=p_actor AND s.created_at<=r.auth_sessions_issued_through) INTO revoked;
  RETURN jsonb_build_object('state','boundary','admission',CASE WHEN retained THEN 'retained' ELSE 'never_admitted' END,'sessionRevoked',revoked);
END;
$function$;
CREATE FUNCTION app_private.staff_reconciliation_revoke(p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE correlation uuid:=gen_random_uuid(); count_revoked integer;
BEGIN
  PERFORM app_private.require_staff_reconciliation_identity(p_actor,p_session);
  count_revoked:=app_private.write_staff_auth_session_revocation(p_actor,p_session,'recovery',correlation);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,correlation_id,safe_details)
    VALUES(p_actor,'sessions.reconcile_own',p_actor,'revoked',correlation,jsonb_build_object('revokedSessions',count_revoked));
  RETURN jsonb_build_object('state','revoked','privateRevoked',true);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_staff_reconciliation_identity(uuid,uuid),app_private.staff_reconciliation_read(uuid,uuid),
  app_private.staff_reconciliation_revoke(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,
  stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,
  stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
