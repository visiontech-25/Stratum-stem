-- Bounded cofounder audit read over existing storage. No new table or delegation. NOT RUN, 2026-11-11.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE INDEX audit_redacted_keyset ON app_private.audit_events(recorded_at DESC,id DESC);
-- Exact known operations only. Unrecognized text is never returned or classified by guessed prefixes.
CREATE FUNCTION app_private.audit_event_purpose(p_operation text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT CASE
    WHEN p_operation = ANY(ARRAY['content.save','content.approve','content.publish','content.withdraw','content.revert',
      'faq.save','faq.approve','faq.publish','faq.withdraw','faq.revert','media.save','media.approve','media.publish','media.withdraw','media.revert',
      'settings.save','settings.approve','settings.publish','settings.withdraw','plan.save','plan.approve','plan.publish','plan.withdraw',
      'profile.save_own','profile.withdraw_own','profile.approve','profile.publish','profile.withdraw',
      'policy.save','policy.approve','policy.publish',
      'legal.save','legal.approve','legal.publish','staff_legal.save','staff_legal.approve','staff_legal.publish']) THEN 'content'
    WHEN p_operation = ANY(ARRAY['members.update','members.deactivate','members.reactivate','invitations.create','invitations.resend','invitations.revoke','invitations.deliver','invitations.accept']) THEN 'access'
    WHEN p_operation = ANY(ARRAY['customer_eligibility.review','customer_eligibility.revoke','support.status','support.assign','support.reply',
      'rights.assign','rights.review','rights.decline','customer.onboard','customer.profile','customer.accept_terms','customer.consent','customer.support','customer.rights','customer.revoke_all']) THEN 'customers'
    WHEN p_operation = ANY(ARRAY['inquiry.submit','inquiry.status','inquiry.reply','inquiry.request_verification','inquiry.send','inquiry.cancel_message','inquiry.contact_confirmed',
      'inquiry.retention','inquiry.hold','inquiry.anonymize','inquiry.export','inquiry.delivery_claim','inquiry.provider_accepted','inquiry.delivery_evidence']) THEN 'inquiries'
    WHEN p_operation = ANY(ARRAY['sessions.admit','sessions.step_up','sessions.logout','sessions.revoke','sessions.revoke_all','sessions.reconcile_own',
      'staff_enrollment.reserve','staff_enrollment.attach','staff_enrollment.verify','staff_enrollment.bind','staff_enrollment.finish','staff_policy.accept',
      'credentials.reauthenticate','credentials.password','credentials.recovery_password','credentials.receipt']) THEN 'security'
    ELSE 'other' END;
$function$;
CREATE FUNCTION app_private.audit_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; purpose_value text; before_id uuid; before_time timestamptz;
  candidates jsonb; result jsonb; last_row jsonb;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_audit' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_audit','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed audit capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current cofounder audit authority required'; END IF;
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object'
    OR octet_length(p_command::text)>512 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>2
    OR NOT(p_command ?& ARRAY['purpose','before']) OR jsonb_typeof(p_command->'purpose') IS DISTINCT FROM 'string'
    OR p_command->>'purpose' NOT IN('all','content','access','customers','inquiries','security','other') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed audit read required'; END IF;
  purpose_value:=p_command->>'purpose';
  IF p_command->'before' IS DISTINCT FROM 'null'::jsonb THEN
    IF jsonb_typeof(p_command->'before') IS DISTINCT FROM 'object'
      OR (SELECT count(*) FROM jsonb_object_keys(p_command->'before'))<>2
      OR NOT(p_command->'before' ?& ARRAY['id','recordedAt'])
      OR jsonb_typeof(p_command->'before'->'id') IS DISTINCT FROM 'string'
      OR p_command->'before'->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      OR jsonb_typeof(p_command->'before'->'recordedAt') IS DISTINCT FROM 'string'
      OR p_command->'before'->>'recordedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Retained audit cursor required'; END IF;
    before_id:=(p_command->'before'->>'id')::uuid;
    SELECT a.recorded_at INTO before_time FROM app_private.audit_events a WHERE a.id=before_id
      AND isfinite(a.recorded_at) AND a.recorded_at<=clock_timestamp()
      AND to_char(a.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')=p_command->'before'->>'recordedAt'
      AND (purpose_value='all' OR app_private.audit_event_purpose(a.operation)=purpose_value);
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Cursor unavailable for audit purpose'; END IF;
  END IF;
  SELECT coalesce(jsonb_agg(row_data ORDER BY recorded_at DESC,id DESC),'[]'::jsonb) INTO candidates FROM (
    SELECT a.id,a.recorded_at,jsonb_build_object('id',a.id,
      'recordedAt',to_char(a.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'purpose',app_private.audit_event_purpose(a.operation),
      'operation',CASE app_private.audit_event_purpose(a.operation)
        WHEN 'content' THEN 'publication_change' WHEN 'access' THEN CASE WHEN a.operation IN('invitations.create','invitations.resend','invitations.revoke','invitations.deliver','invitations.accept') THEN 'invitation_change' ELSE 'member_change' END
        WHEN 'customers' THEN 'customer_change' WHEN 'inquiries' THEN 'inquiry_change' WHEN 'security' THEN 'session_change' ELSE 'other' END,
      'outcome',a.outcome) AS row_data
    FROM app_private.audit_events a
    WHERE isfinite(a.recorded_at) AND a.recorded_at>=timestamptz '0001-01-01 00:00:00+00'
      AND a.recorded_at<timestamptz '10000-01-01 00:00:00+00' AND a.recorded_at<=clock_timestamp()
      AND (purpose_value='all' OR app_private.audit_event_purpose(a.operation)=purpose_value)
      AND (before_id IS NULL OR (a.recorded_at,a.id)<(before_time,before_id))
    ORDER BY a.recorded_at DESC,a.id DESC LIMIT 31
  ) bounded;
  last_row:=CASE WHEN jsonb_array_length(candidates)>30 THEN candidates->29 ELSE NULL END;
  SELECT jsonb_build_object('state','listed','purpose',purpose_value,'events',coalesce(jsonb_agg(value ORDER BY ordinal),'[]'::jsonb),
    'next',CASE WHEN last_row IS NULL THEN NULL ELSE jsonb_build_object('id',last_row->'id','recordedAt',last_row->'recordedAt') END)
    INTO result FROM jsonb_array_elements(candidates) WITH ORDINALITY AS rows(value,ordinal) WHERE ordinal<=30;
  IF octet_length(result::text)>65536 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Audit page exceeds bound'; END IF;
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Audit authority changed'; END IF;
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.audit_event_purpose(text),app_private.audit_read(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_audit;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
