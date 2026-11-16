-- Cofounder customer/storage overview after0058. Authored 2026-11-13, NOT RUN.
-- Extends the existing fixed audit reader without adding tables, roles, runtime callables or direct table grants.
-- Exact retained customer count, native test separation and sampled PostgreSQL bytes only.
-- No active/closed classification, analytics identity joining, contact disclosure or provider health/quota claim.
-- Existing AUDIT_SQL_REVIEWED/AUDIT_REDACTION_REVIEWED evidence must cover this broadened read before use.
-- Native customer work is capped at100001 rows; an inventory above100000 fails rather than returning partial totals.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Preserve the original function OID, exact legacy event/cursor contract, shared lock and current cofounder checks.
CREATE OR REPLACE FUNCTION app_private.audit_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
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
  IF p_command='{"kind":"overview"}'::jsonb THEN
    -- Count the onboarding store once without joining Auth, profiles, activity or visitor data.
    -- Refuse over-budget inventories instead of returning a truncated total.
    WITH bounded AS MATERIALIZED (SELECT is_test FROM app_private.customers LIMIT 100001),
    counts AS (SELECT count(*) AS total, count(*) FILTER(WHERE NOT is_test) AS customers,
      count(*) FILTER(WHERE is_test) AS tests FROM bounded)
    SELECT CASE WHEN total>100000 THEN NULL ELSE jsonb_build_object(
      'state','overview','recordedAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'customerDefinition','retained_onboarded_records','customerCount',customers,
      'testCustomerCount',tests,'totalCustomerCount',total,
      'databaseBytes',pg_database_size(current_database())::text,
      'customerTableBytes',pg_total_relation_size('app_private.customers'::regclass)::text) END
      INTO result FROM counts;
    IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Customer overview exceeds read bound'; END IF;
  ELSE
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
  END IF;
  IF octet_length(result::text)>65536 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Audit page exceeds bound'; END IF;
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Audit authority changed'; END IF;
  RETURN result;
END;
$function$;

-- Retain the existing stratum_audit EXECUTE grant; no other runtime acquires this read.
REVOKE ALL ON FUNCTION app_private.audit_read(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
