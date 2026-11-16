-- After0062 and role0074; before grant0075. SOURCE ONLY, NOT RUN.
-- Four sanitized operator measurements per batch. No private payload, URL, Auth identity or provider/ledger authority.
-- Runtime append-only; an independently authorized migrator/operator may prune reviewed old samples, without disabling guards.
-- Admission caps: 10,000 retained batches, 120 new batches/hour, ten-minute observation age, 30-second clock-skew allowance.
-- Latest-received batch is a sample, never an availability guarantee. Missing/15-minute-old evidence is unavailable/stale.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.health_probe_batches (
  id uuid PRIMARY KEY,
  samples jsonb NOT NULL CHECK(jsonb_typeof(samples)='array' AND jsonb_array_length(samples)=4 AND octet_length(samples::text)<=8192),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(received_at))
);
CREATE INDEX health_probe_received ON app_private.health_probe_batches(received_at DESC,id DESC);
ALTER TABLE app_private.health_probe_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.health_probe_batches FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,
  stratum_support,stratum_rights,stratum_payment_customer,stratum_audit,stratum_health_probe;
CREATE TRIGGER health_probe_no_update BEFORE UPDATE ON app_private.health_probe_batches
  FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER health_probe_no_truncate BEFORE TRUNCATE ON app_private.health_probe_batches
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();

CREATE FUNCTION app_private.guard_health_probe_batch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE sample jsonb; actual text[]; expected text[]; observed timestamptz; expiry timestamptz;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_health_probe' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_health_probe','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Isolated health writer required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('health-probe-writer',0));
  NEW.received_at:=clock_timestamp();
  IF jsonb_typeof(NEW.samples) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.samples)<>4 OR octet_length(NEW.samples::text)>8192
    OR (SELECT count(DISTINCT (item->>'service',item->>'check')) FROM jsonb_array_elements(NEW.samples) item)<>4
    OR (SELECT count(DISTINCT item->>'correlationId') FROM jsonb_array_elements(NEW.samples) item)<>4 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Four distinct minimal probe samples required'; END IF;
  IF (SELECT count(*) FROM (SELECT id FROM app_private.health_probe_batches LIMIT 10000) bounded)>=10000
    OR (SELECT count(*) FROM (SELECT id FROM app_private.health_probe_batches
      WHERE received_at>NEW.received_at-interval '1 hour' LIMIT 120) bounded)>=120 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Probe evidence storage or ingestion bound reached'; END IF;
  FOR sample IN SELECT value FROM jsonb_array_elements(NEW.samples) LOOP
    IF jsonb_typeof(sample) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Minimal probe object required'; END IF;
    SELECT array_agg(key ORDER BY key) INTO actual FROM jsonb_object_keys(sample) key;
    SELECT array_agg(key ORDER BY key) INTO expected FROM unnest(CASE WHEN sample->>'check'='tls_certificate' AND sample->>'state' IN('passed','warning')
      THEN ARRAY['service','check','state','severity','category','correlationId','observedAt','durationMs','retryState','certificateExpiresAt','warningDays']
      ELSE ARRAY['service','check','state','severity','category','correlationId','observedAt','durationMs','retryState'] END) key;
    IF actual IS DISTINCT FROM expected OR sample->>'service' NOT IN('public','admin') OR sample->>'check' NOT IN('http_liveness','tls_certificate')
      OR sample->>'state' NOT IN('passed','warning','problem') OR sample->>'severity' IS DISTINCT FROM (CASE sample->>'state'
        WHEN 'passed' THEN 'info' WHEN 'warning' THEN 'warning' ELSE 'error' END)
      OR sample->>'retryState' IS DISTINCT FROM 'not_retried' OR jsonb_typeof(sample->'durationMs') IS DISTINCT FROM 'number'
      OR sample->>'durationMs' !~ '^(0|[1-9][0-9]{0,4})$' OR (sample->>'durationMs')::integer>60000
      OR jsonb_typeof(sample->'correlationId') IS DISTINCT FROM 'string'
      OR sample->>'correlationId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      OR jsonb_typeof(sample->'observedAt') IS DISTINCT FROM 'string' OR length(sample->>'observedAt')>40
      OR sample->>'observedAt' !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$'
      OR EXISTS(SELECT 1 FROM unnest(ARRAY['service','check','state','severity','category','retryState']) key
        WHERE jsonb_typeof(sample->key) IS DISTINCT FROM 'string') THEN RAISE EXCEPTION 'Invalid minimal probe fields'; END IF;
    observed:=(sample->>'observedAt')::timestamptz;
    IF NOT isfinite(observed) OR observed>NEW.received_at+interval '30 seconds' OR observed<NEW.received_at-interval '10 minutes' THEN
      RAISE EXCEPTION 'Fresh probe observation required'; END IF;
    IF sample->>'check'='http_liveness' THEN
      IF sample->>'state'='warning' OR sample->>'state'='passed' AND sample->>'category'<>'route_responded'
        OR sample->>'state'='problem' AND sample->>'category' NOT IN('http_unavailable','receipt_invalid','interrupted','timeout','transport_error',
          'certificate_expired','certificate_not_yet_valid','certificate_hostname','certificate_untrusted') THEN
        RAISE EXCEPTION 'HTTP probe state mismatch'; END IF;
    ELSIF sample->>'state'='problem' THEN
      IF sample->>'category' NOT IN('certificate_evidence_unavailable','interrupted','timeout','transport_error','certificate_expired',
        'certificate_not_yet_valid','certificate_hostname','certificate_untrusted') THEN RAISE EXCEPTION 'Certificate problem mismatch'; END IF;
    ELSE
      IF sample->'warningDays' IS DISTINCT FROM '14'::jsonb OR jsonb_typeof(sample->'certificateExpiresAt') IS DISTINCT FROM 'string'
        OR length(sample->>'certificateExpiresAt')>40 OR sample->>'certificateExpiresAt' !~ '^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$' THEN
        RAISE EXCEPTION 'Certificate time evidence required'; END IF;
      expiry:=(sample->>'certificateExpiresAt')::timestamptz;
      IF NOT isfinite(expiry) OR expiry<=observed
        OR sample->>'state'='warning' AND (sample->>'category'<>'certificate_expiring' OR expiry>observed+interval '14 days')
        OR sample->>'state'='passed' AND (sample->>'category'<>'certificate_valid' OR expiry<=observed+interval '14 days') THEN
        RAISE EXCEPTION 'Certificate evidence/state mismatch'; END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER health_probe_insert BEFORE INSERT ON app_private.health_probe_batches
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_health_probe_batch();

CREATE FUNCTION app_private.health_probe_record(p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE batch_id uuid; previous app_private.health_probe_batches;
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_health_probe' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_health_probe','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Isolated health writer required'; END IF;
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>8192
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>2 OR NOT(p_command ?& ARRAY['batchId','samples'])
    OR jsonb_typeof(p_command->'batchId') IS DISTINCT FROM 'string'
    OR p_command->>'batchId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'Exact health batch required'; END IF;
  batch_id:=(p_command->>'batchId')::uuid;
  PERFORM pg_advisory_xact_lock(hashtextextended('health-probe-writer',0));
  SELECT * INTO previous FROM app_private.health_probe_batches WHERE id=batch_id;
  IF previous.id IS NOT NULL THEN
    IF previous.samples IS DISTINCT FROM p_command->'samples' THEN RAISE EXCEPTION 'Health batch idempotency conflict'; END IF;
  ELSE
    INSERT INTO app_private.health_probe_batches(id,samples) VALUES(batch_id,p_command->'samples') RETURNING * INTO previous;
  END IF;
  RETURN jsonb_build_object('state','recorded','batchId',previous.id,'receivedAt',previous.received_at);
END;
$function$;

-- Existing redacted-event/customer overview behavior stays internal and unchanged.
ALTER FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) RENAME TO audit_read_before_health_probe;
CREATE FUNCTION app_private.audit_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; latest app_private.health_probe_batches; observed timestamptz; result jsonb;
BEGIN
  IF p_command IS DISTINCT FROM '{"kind":"health"}'::jsonb THEN
    RETURN app_private.audit_read_before_health_probe(p_handle,p_actor,p_session,p_command); END IF;
  IF current_setting('role') IS DISTINCT FROM 'stratum_audit' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_audit','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed audit read capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current cofounder health read required'; END IF;
  SELECT * INTO latest FROM app_private.health_probe_batches ORDER BY received_at DESC,id DESC LIMIT 1;
  observed:=clock_timestamp();
  result:=jsonb_build_object('state','health','recordedAt',observed,'source','operator_probe','staleAfterSeconds',900,
    'batch',CASE WHEN latest.id IS NULL THEN NULL ELSE jsonb_build_object('batchId',latest.id,'samples',latest.samples) END,
    'receivedAt',latest.received_at,
    'unavailable',jsonb_build_array('protected_workflows','isolated_backend','payments','mqtt','notification_delivery','backup_restore_age','abuse_control'));
  PERFORM app_private.require_live_staff_session(p_handle,p_actor,p_session);
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.guard_health_probe_batch(),app_private.health_probe_record(jsonb),
  app_private.audit_read_before_health_probe(text,uuid,uuid,jsonb),app_private.audit_read(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights,
    stratum_payment_customer,stratum_audit,stratum_health_probe;
GRANT EXECUTE ON FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) TO stratum_audit;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
