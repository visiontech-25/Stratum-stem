-- After0064 and role0076; before grant0077. SOURCE ONLY, NOT RUN.
-- Consent coverage is incomplete; tab sessions, reloads, bots and spoofed class cannot count unique people.
-- No visitor/session/Auth/contact/network key is retained. One-request UUID/digest receipts expire after24 hours.
-- Only operator-reviewed, current privacy-bound policy permits collection; no default retention/legal basis is invented.
-- Africa/Nairobi day buckets, 1..31 reviewed retention days; ingestion stops at bounded capacity rather than truncating.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.visit_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), enabled boolean NOT NULL DEFAULT false,
  privacy_digest text NOT NULL CHECK(privacy_digest ~ '^[a-f0-9]{64}$'),
  retention_days integer NOT NULL CHECK(retention_days BETWEEN 1 AND 31),
  approved_reference text NOT NULL CHECK(length(approved_reference) BETWEEN 1 AND 200),
  reviewed_at timestamptz NOT NULL CHECK(isfinite(reviewed_at))
);
CREATE TABLE app_private.visit_delivery_receipts (
  event_id uuid PRIMARY KEY, command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  received_at timestamptz NOT NULL CHECK(isfinite(received_at))
);
CREATE INDEX visit_receipts_received ON app_private.visit_delivery_receipts(received_at);
CREATE TABLE app_private.visit_daily_aggregates (
  day date NOT NULL CHECK(isfinite(day)),
  route text NOT NULL CHECK(route IN('home','studio','academy','services','courses','proof','contact','visit','demo','legal')),
  classification text NOT NULL CHECK(classification IN('anonymous','signed_in','unknown')),
  page_views bigint NOT NULL CHECK(page_views BETWEEN 1 AND 1000000000),
  visit_starts bigint NOT NULL CHECK(visit_starts BETWEEN 0 AND page_views),
  PRIMARY KEY(day,route,classification)
);
ALTER TABLE app_private.visit_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.visit_delivery_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.visit_daily_aggregates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.visit_policy,app_private.visit_delivery_receipts,app_private.visit_daily_aggregates
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_audit,stratum_health_probe,stratum_visit_ingest;

CREATE FUNCTION app_private.visit_record(p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE policy app_private.visit_policy; previous app_private.visit_delivery_receipts; observed timestamptz;
  occurred timestamptz; event_id_value uuid; digest_value text; local_day date;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_visit_ingest' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_visit_ingest','MEMBER')
    OR current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Isolated current visit writer required'; END IF;
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>6
    OR NOT(p_command ?& ARRAY['eventId','occurredAt','route','classification','newVisit','privacyDigest'])
    OR jsonb_typeof(p_command->'eventId') IS DISTINCT FROM 'string'
    OR p_command->>'eventId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_command->'occurredAt') IS DISTINCT FROM 'string'
    OR p_command->>'occurredAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$'
    OR jsonb_typeof(p_command->'route') IS DISTINCT FROM 'string'
    OR p_command->>'route' NOT IN('home','studio','academy','services','courses','proof','contact','visit','demo','legal')
    OR jsonb_typeof(p_command->'classification') IS DISTINCT FROM 'string'
    OR p_command->>'classification' NOT IN('anonymous','signed_in','unknown')
    OR jsonb_typeof(p_command->'newVisit') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_command->'privacyDigest') IS DISTINCT FROM 'string'
    OR p_command->>'privacyDigest' !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact minimal visit observation required'; END IF;
  -- Same ordering as private content/legal readers; prevents collection through concurrent policy withdrawal.
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_advisory_xact_lock(hashtextextended('consented-visit-writer',0));
  SELECT * INTO policy FROM app_private.visit_policy WHERE singleton FOR SHARE;
  observed:=clock_timestamp(); occurred:=(p_command->>'occurredAt')::timestamptz;
  IF policy.enabled IS DISTINCT FROM true OR policy.reviewed_at>observed
    OR policy.privacy_digest IS DISTINCT FROM p_command->>'privacyDigest'
    OR NOT EXISTS(SELECT 1 FROM app_private.legal_documents WHERE audience='customer' AND kind='privacy'
      AND retired_at IS NULL AND effective_at<=observed AND created_at<=observed
      AND length(approved_reference)>0 AND content_digest=policy.privacy_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current optional analytics policy required'; END IF;
  IF NOT isfinite(occurred) OR occurred>observed+interval '30 seconds' OR occurred<observed-interval '10 minutes' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fresh optional observation required'; END IF;
  event_id_value:=(p_command->>'eventId')::uuid;
  digest_value:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  SELECT * INTO previous FROM app_private.visit_delivery_receipts WHERE event_id=event_id_value;
  IF previous.event_id IS NOT NULL THEN
    IF previous.command_digest IS DISTINCT FROM digest_value THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Visit delivery idempotency conflict'; END IF;
    RETURN jsonb_build_object('state','recorded','eventId',previous.event_id,'receivedAt',previous.received_at);
  END IF;
  -- Reviewed aggregate expiry is day-based; the deduplication store contains no route, class or event body.
  local_day:=(observed AT TIME ZONE 'Africa/Nairobi')::date;
  DELETE FROM app_private.visit_delivery_receipts WHERE received_at<observed-interval '24 hours';
  DELETE FROM app_private.visit_daily_aggregates WHERE day<local_day-(policy.retention_days-1);
  IF (SELECT count(*) FROM (SELECT event_id FROM app_private.visit_delivery_receipts LIMIT 150000) bounded)>=150000
    OR (SELECT count(*) FROM (SELECT event_id FROM app_private.visit_delivery_receipts
      WHERE received_at>observed-interval '1 hour' LIMIT 6000) bounded)>=6000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Visit admission capacity reached'; END IF;
  INSERT INTO app_private.visit_daily_aggregates(day,route,classification,page_views,visit_starts)
    VALUES(local_day,p_command->>'route',p_command->>'classification',1,CASE WHEN (p_command->>'newVisit')::boolean THEN 1 ELSE 0 END)
    ON CONFLICT(day,route,classification) DO UPDATE SET page_views=app_private.visit_daily_aggregates.page_views+1,
      visit_starts=app_private.visit_daily_aggregates.visit_starts+EXCLUDED.visit_starts;
  INSERT INTO app_private.visit_delivery_receipts(event_id,command_digest,received_at) VALUES(event_id_value,digest_value,observed);
  RETURN jsonb_build_object('state','recorded','eventId',event_id_value,'receivedAt',observed);
END;
$function$;

ALTER FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) RENAME TO audit_read_before_visits;
CREATE FUNCTION app_private.audit_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; policy app_private.visit_policy; observed timestamptz; days_value integer; rows_value jsonb;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'visits' THEN
    RETURN app_private.audit_read_before_visits(p_handle,p_actor,p_session,p_command); END IF;
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>2
    OR NOT(p_command ?& ARRAY['kind','days']) OR jsonb_typeof(p_command->'days') IS DISTINCT FROM 'number'
    OR p_command->>'days' !~ '^([1-9]|[12][0-9]|3[01])$' THEN RAISE EXCEPTION 'Bounded visit window required'; END IF;
  IF current_setting('role') IS DISTINCT FROM 'stratum_audit' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_audit','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed audit read capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current cofounder visit read required'; END IF;
  SELECT * INTO policy FROM app_private.visit_policy WHERE singleton;
  observed:=clock_timestamp(); days_value:=(p_command->>'days')::integer;
  IF policy.singleton IS NULL OR policy.enabled IS DISTINCT FROM true OR policy.reviewed_at>observed
    OR NOT EXISTS(SELECT 1 FROM app_private.legal_documents WHERE audience='customer' AND kind='privacy' AND retired_at IS NULL
      AND effective_at<=observed AND content_digest=policy.privacy_digest AND length(approved_reference)>0) THEN
    RETURN jsonb_build_object('state','visits_unavailable'); END IF;
  days_value:=least(days_value,policy.retention_days);
  SELECT coalesce(jsonb_agg(jsonb_build_object('day',day,'route',route,'classification',classification,
    'pageViews',page_views::text,'visitStarts',visit_starts::text) ORDER BY day,route,classification),'[]'::jsonb) INTO rows_value
    FROM app_private.visit_daily_aggregates WHERE day BETWEEN (observed AT TIME ZONE 'Africa/Nairobi')::date-(days_value-1)
      AND (observed AT TIME ZONE 'Africa/Nairobi')::date;
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','visits','recordedAt',observed,'timezone','Africa/Nairobi','days',days_value,
    'retentionDays',policy.retention_days,'rows',rows_value,'definition','consented_tab_activity_windows',
    'classificationSource','descriptive_only','coverage','opt_in_only','uniquePeople',NULL);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.visit_record(jsonb),app_private.audit_read_before_visits(text,uuid,uuid,jsonb),
  app_private.audit_read(text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,
    stratum_audit,stratum_health_probe,stratum_visit_ingest;
GRANT EXECUTE ON FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) TO stratum_audit;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
