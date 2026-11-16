-- After0025/grants0040. Forward own history through the existing read signature/context; NOT RUN, 2026-11-10.
-- Existing nine-function customer capability remains nine. No staff notes/review references/other identity projection.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE INDEX customer_acceptance_history ON app_private.legal_acceptances(user_id,accepted_at DESC,document_id DESC);
CREATE INDEX customer_support_history ON app_private.support_reports(customer_id,created_at DESC,id DESC);
CREATE INDEX customer_rights_history ON app_private.customer_rights_requests(customer_id,created_at DESC,id DESC);
ALTER FUNCTION app_private.customer_read(text) RENAME TO customer_read_account_core;
REVOKE ALL ON FUNCTION app_private.customer_read_account_core(text) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,
  stratum_members,stratum_invitations,stratum_invitation_delivery,stratum_invitation_acceptance,stratum_customer_eligibility,stratum_media,
  stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,
  stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation;
CREATE FUNCTION app_private.customer_read(p_payload text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE data jsonb; context app_private.customer_operation_contexts; scope_value text; cursor_id uuid; cursor_time timestamptz;
  entries jsonb; more boolean; next_id uuid;
BEGIN
  IF p_payload IS NULL OR octet_length(p_payload)>16384 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded owned read required'; END IF;
  data:=p_payload::jsonb;
  IF NOT(data ? 'history') THEN RETURN app_private.customer_read_account_core(p_payload); END IF;
  context:=app_private.consume_customer_operation('read');
  data:=app_private.customer_validate_payload(context,p_payload,ARRAY['kind','history']);
  IF jsonb_typeof(data->'history') IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(data->'history'))<>2
    OR NOT((data->'history') ?& ARRAY['scope','after']) OR jsonb_typeof(data->'history'->'scope') IS DISTINCT FROM 'string'
    OR jsonb_typeof(data->'history'->'after') NOT IN('string','null') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned history scope/cursor required'; END IF;
  scope_value:=data->'history'->>'scope'; cursor_id:=(data->'history'->>'after')::uuid;
  IF scope_value NOT IN('consent','acceptance','support','rights') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported owned history scope'; END IF;
  -- Cursor timestamps come from the same owned row, avoiding loss of native microsecond precision in browser timestamps.
  IF cursor_id IS NOT NULL THEN
    CASE scope_value
      WHEN 'consent' THEN SELECT recorded_at INTO cursor_time FROM app_private.consent_events WHERE id=cursor_id AND user_id=context.user_id;
      WHEN 'acceptance' THEN SELECT a.accepted_at INTO cursor_time FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
        WHERE a.document_id=cursor_id AND a.user_id=context.user_id AND d.audience='customer' AND d.kind IN('terms','privacy');
      WHEN 'support' THEN SELECT created_at INTO cursor_time FROM app_private.support_reports WHERE id=cursor_id AND customer_id=context.user_id;
      WHEN 'rights' THEN SELECT created_at INTO cursor_time FROM app_private.customer_rights_requests WHERE id=cursor_id AND customer_id=context.user_id;
    END CASE;
    IF cursor_time IS NULL OR NOT isfinite(cursor_time) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned same-scope history cursor required'; END IF;
  END IF;
  IF scope_value='consent' THEN
    WITH candidates AS (SELECT id,recorded_at,purpose,granted,notice_version FROM app_private.consent_events WHERE user_id=context.user_id
      AND (cursor_id IS NULL OR (recorded_at,id)<(cursor_time,cursor_id)) ORDER BY recorded_at DESC,id DESC LIMIT 31),
      visible AS (SELECT * FROM candidates ORDER BY recorded_at DESC,id DESC LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('kind','consent','id',id,'recordedAt',recorded_at,'purpose',purpose,'granted',granted,'noticeVersion',notice_version)
      ORDER BY recorded_at DESC,id DESC) FROM visible),'[]'::jsonb),(SELECT count(*)>30 FROM candidates),
      (SELECT id FROM visible ORDER BY recorded_at,id LIMIT 1) INTO entries,more,next_id;
  ELSIF scope_value='acceptance' THEN
    WITH candidates AS (SELECT a.document_id AS id,a.accepted_at,a.acceptance_kind,d.kind,d.version,d.title,d.content_digest
      FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
      WHERE a.user_id=context.user_id AND d.audience='customer' AND d.kind IN('terms','privacy')
      AND (cursor_id IS NULL OR (a.accepted_at,a.document_id)<(cursor_time,cursor_id)) ORDER BY a.accepted_at DESC,a.document_id DESC LIMIT 31),
      visible AS (SELECT * FROM candidates ORDER BY accepted_at DESC,id DESC LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('kind','acceptance','id',id,'recordedAt',accepted_at,'acceptanceKind',acceptance_kind,
      'documentKind',kind,'documentVersion',version,'title',title,'digest',content_digest) ORDER BY accepted_at DESC,id DESC) FROM visible),'[]'::jsonb),
      (SELECT count(*)>30 FROM candidates),(SELECT id FROM visible ORDER BY accepted_at,id LIMIT 1) INTO entries,more,next_id;
  ELSIF scope_value='support' THEN
    WITH candidates AS (SELECT id,created_at,category,message,status,version FROM app_private.support_reports WHERE customer_id=context.user_id
      AND (cursor_id IS NULL OR (created_at,id)<(cursor_time,cursor_id)) ORDER BY created_at DESC,id DESC LIMIT 31),
      visible AS (SELECT * FROM candidates ORDER BY created_at DESC,id DESC LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('kind','support','id',id,'recordedAt',created_at,'category',category,'message',message,'status',status,'version',version)
      ORDER BY created_at DESC,id DESC) FROM visible),'[]'::jsonb),(SELECT count(*)>30 FROM candidates),
      (SELECT id FROM visible ORDER BY created_at,id LIMIT 1) INTO entries,more,next_id;
  ELSE
    WITH candidates AS (SELECT id,created_at,request_type,message,status FROM app_private.customer_rights_requests WHERE customer_id=context.user_id
      AND (cursor_id IS NULL OR (created_at,id)<(cursor_time,cursor_id)) ORDER BY created_at DESC,id DESC LIMIT 31),
      visible AS (SELECT * FROM candidates ORDER BY created_at DESC,id DESC LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('kind','rights','id',id,'recordedAt',created_at,'requestType',request_type,'message',message,'status',status)
      ORDER BY created_at DESC,id DESC) FROM visible),'[]'::jsonb),(SELECT count(*)>30 FROM candidates),
      (SELECT id FROM visible ORDER BY created_at,id LIMIT 1) INTO entries,more,next_id;
  END IF;
  PERFORM app_private.require_live_customer(context.user_id,context.session_id,context.verified_email,context.expires_at);
  RETURN jsonb_build_object('state','history','scope',scope_value,'entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.customer_read(text) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,
  stratum_members,stratum_invitations,stratum_invitation_delivery,stratum_invitation_acceptance,stratum_customer_eligibility,stratum_media,
  stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery,
  stratum_staff_policy,stratum_staff_legal,stratum_staff_enrollment,stratum_staff_reconciliation;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
