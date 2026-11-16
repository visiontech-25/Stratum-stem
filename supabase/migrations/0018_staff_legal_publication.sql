-- Reviewed staff-document drafts/replacement, using existing legal records/versions/MFA ledger.
-- Authored 2026-11-10; NOT RUN. Forward after0017/permissions0024, then permissions0025.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.legal_records ADD COLUMN audience app_private.legal_audience NOT NULL DEFAULT 'customer';
CREATE FUNCTION app_private.guard_legal_record_audience()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF NEW.audience IS DISTINCT FROM OLD.audience THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Legal audience is immutable'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER legal_record_audience BEFORE UPDATE ON app_private.legal_records FOR EACH ROW EXECUTE FUNCTION app_private.guard_legal_record_audience();

-- Preserve authored customer definitions and close their shared-record boundary before staff records exist.
ALTER FUNCTION app_private.legal_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO legal_change_core_0011;
REVOKE ALL ON FUNCTION app_private.legal_change_core_0011(text,uuid,uuid,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,stratum_legal;
CREATE FUNCTION app_private.legal_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.require_legal_runtime(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR EXISTS(SELECT 1 FROM app_private.legal_records
      WHERE id=(p_command->>'id')::uuid AND audience<>'customer') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Customer legal scope required'; END IF;
  RETURN app_private.legal_change_core_0011(p_handle,p_actor,p_session,p_command,p_challenge,p_factor);
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.legal_list(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.require_legal_runtime(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','listed','records',COALESCE((SELECT jsonb_agg(app_private.legal_projection(id) ORDER BY id)
    FROM app_private.legal_records WHERE audience='customer'),'[]'::jsonb),
    'currentDocuments',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'version',version,'title',title) ORDER BY kind)
      FROM app_private.legal_documents WHERE audience='customer' AND retired_at IS NULL),'[]'::jsonb));
END;
$function$;
CREATE FUNCTION app_private.require_staff_legal_runtime(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_staff_legal' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_staff_legal','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Staff legal runtime required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cofounder staff legal authority required'; END IF;
  RETURN own_session;
END;
$function$;
CREATE FUNCTION app_private.staff_legal_projection(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',r.id,'version',r.version,'state',r.state,'fields',r.payload,'documentId',r.document_id,
    'currentDocument',EXISTS(SELECT 1 FROM app_private.legal_documents d WHERE d.id=r.document_id
      AND d.audience='staff' AND d.retired_at IS NULL AND d.effective_at<=statement_timestamp()))
  FROM app_private.legal_records r WHERE r.id=p_id AND r.audience='staff';
$function$;
CREATE FUNCTION app_private.staff_legal_list(p_handle text,p_actor uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM app_private.require_staff_legal_runtime(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','listed','records',COALESCE((SELECT jsonb_agg(app_private.staff_legal_projection(id) ORDER BY id)
    FROM app_private.legal_records WHERE audience='staff'),'[]'::jsonb),
    'currentDocuments',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'kind',kind,'version',version,'title',title) ORDER BY kind)
      FROM app_private.legal_documents WHERE audience='staff' AND retired_at IS NULL),'[]'::jsonb));
END;
$function$;
CREATE FUNCTION app_private.staff_legal_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.legal_records; predecessor app_private.legal_documents;
  operation text; target_id uuid; expected_version bigint; payload jsonb; next_state text; document_id uuid; observed timestamptz; body text;
BEGIN
  own_session:=app_private.require_staff_legal_runtime(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>24000
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid staff legal command'; END IF;
  operation:=p_command->>'kind'; target_id:=(p_command->>'id')::uuid; expected_version:=(p_command->>'version')::bigint;
  IF operation NOT IN('save','approve','publish') OR expected_version NOT BETWEEN 0 AND 2147483644
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE WHEN operation='save' THEN 4 ELSE 3 END)
    OR NOT(p_command ?& ARRAY['kind','id','version']) OR operation='save' AND NOT(p_command ? 'fields') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid staff legal operation'; END IF;
  SELECT * INTO target FROM app_private.legal_records WHERE id=target_id FOR UPDATE;
  IF target.id IS NULL THEN
    IF operation<>'save' OR expected_version<>0 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Staff legal version conflict'; END IF;
    IF (SELECT count(*) FROM app_private.legal_records)>=50 THEN
      RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Staff legal editor capacity reached'; END IF;
  ELSIF target.audience<>'staff' OR target.version<>expected_version THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Staff legal scope/version conflict'; END IF;
  IF operation='approve' AND target.state IS DISTINCT FROM 'draft' OR operation='publish' AND target.state IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Invalid staff legal transition'; END IF;
  payload:=CASE WHEN operation='save' THEN p_command->'fields' ELSE target.payload END;
  PERFORM app_private.validate_legal_payload(payload);
  IF operation IN('approve','publish') THEN
    SELECT * INTO predecessor FROM app_private.legal_documents WHERE audience='staff' AND kind=(payload->>'kind')::app_private.legal_kind
      AND retired_at IS NULL FOR UPDATE;
    IF predecessor.id IS DISTINCT FROM (payload->>'replacesDocumentId')::uuid
      OR predecessor.id IS NOT NULL AND (NOT isfinite(predecessor.effective_at) OR predecessor.effective_at>statement_timestamp())
      OR EXISTS(SELECT 1 FROM app_private.legal_documents WHERE audience='staff' AND kind=(payload->>'kind')::app_private.legal_kind
        AND version=payload->>'documentVersion') THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Staff legal predecessor/version conflict'; END IF;
  END IF;
  observed:=clock_timestamp();
  IF p_factor IS DISTINCT FROM own_session.auth_factor_id OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges
    WHERE id=p_challenge AND factor_id=p_factor AND verified_at>observed-interval '60 seconds' AND verified_at<=observed)
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.faq_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.staff_policy_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh staff legal verification required'; END IF;
  INSERT INTO app_private.legal_mfa_uses(challenge_id,actor_id,handle_digest,record_id,operation,expected_version)
    VALUES(p_challenge,p_actor,p_handle,target_id,operation,expected_version);
  document_id:=target.document_id;
  IF operation='publish' THEN
    -- Acceptance history is never rewritten. Current admission must reaccept via the separate own-policy workflow.
    IF predecessor.id IS NOT NULL THEN UPDATE app_private.legal_documents SET retired_at=observed WHERE id=predecessor.id; END IF;
    body:=app_private.legal_body(payload); document_id:=gen_random_uuid();
    INSERT INTO app_private.legal_documents(id,audience,kind,version,title,body,content_digest,effective_at,approved_reference,created_at)
      VALUES(document_id,'staff',(payload->>'kind')::app_private.legal_kind,payload->>'documentVersion',payload->>'title',body,
        encode(sha256(convert_to(body,'UTF8')),'hex'),statement_timestamp(),payload->>'reviewReference',statement_timestamp());
  END IF;
  next_state:=CASE operation WHEN 'save' THEN 'draft' WHEN 'approve' THEN 'approved' ELSE 'published' END;
  INSERT INTO app_private.legal_records(id,version,state,payload,document_id,audience) VALUES(target_id,expected_version+1,next_state,payload,document_id,'staff')
    ON CONFLICT(id) DO UPDATE SET version=EXCLUDED.version,state=EXCLUDED.state,payload=EXCLUDED.payload,document_id=EXCLUDED.document_id;
  INSERT INTO app_private.legal_versions(id,version,state,payload,document_id) VALUES(target_id,expected_version+1,next_state,payload,document_id);
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'staff_legal.'||operation,target_id,'committed',jsonb_build_object('version',expected_version+1,'audience','staff','destination',payload->>'kind'));
  RETURN jsonb_build_object('state','committed','record',app_private.staff_legal_projection(target_id));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.guard_legal_record_audience(),app_private.legal_change(text,uuid,uuid,jsonb,uuid,uuid),
  app_private.require_staff_legal_runtime(text,uuid,uuid),app_private.staff_legal_projection(uuid),app_private.staff_legal_list(text,uuid,uuid),
  app_private.staff_legal_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,
    stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,stratum_staff_policy,stratum_staff_legal;
GRANT EXECUTE ON FUNCTION app_private.legal_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_legal;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
