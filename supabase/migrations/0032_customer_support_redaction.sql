-- After0031/grants0048. One resolved non-billing support report, not account deletion. NOT RUN, 2026-11-10.
-- Original eight remain unchanged. No Auth/legal/financial/provider mutation or automatic sweep.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.customer_rights_support_redactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES app_private.customer_rights_requests(id) ON DELETE RESTRICT,
  request_version bigint NOT NULL CHECK(request_version BETWEEN 1 AND 999999999999999),
  policy_version bigint NOT NULL CHECK(policy_version BETWEEN 1 AND 999999999999999),
  report_id uuid NOT NULL UNIQUE REFERENCES app_private.support_reports(id) ON DELETE RESTRICT,
  previous_version bigint NOT NULL CHECK(previous_version BETWEEN 1 AND 999999999999998),
  resulting_version bigint NOT NULL CHECK(resulting_version=previous_version+1),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  message_digest text NOT NULL CHECK(message_digest ~ '^[a-f0-9]{64}$'),
  replies_digest text NOT NULL CHECK(replies_digest ~ '^[a-f0-9]{64}$'),
  reply_count integer NOT NULL CHECK(reply_count BETWEEN 0 AND 200),
  review_reference text NOT NULL CHECK(length(btrim(review_reference)) BETWEEN 1 AND 200 AND review_reference=btrim(review_reference) AND review_reference !~ '[[:cntrl:]]'),
  lawful_basis_reference text NOT NULL CHECK(length(btrim(lawful_basis_reference)) BETWEEN 1 AND 200 AND lawful_basis_reference=btrim(lawful_basis_reference) AND lawful_basis_reference !~ '[[:cntrl:]]'),
  created_at timestamptz NOT NULL CHECK(isfinite(created_at)), UNIQUE(request_id,review_reference),
  CHECK(review_reference<>lawful_basis_reference)
);
CREATE INDEX rights_support_redaction_history ON app_private.customer_rights_support_redactions(request_id,created_at DESC,id DESC);
ALTER TABLE app_private.customer_rights_support_redactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_rights_support_redactions FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE TRIGGER rights_support_redactions_immutable BEFORE UPDATE OR DELETE ON app_private.customer_rights_support_redactions FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER rights_support_redactions_no_truncate BEFORE TRUNCATE ON app_private.customer_rights_support_redactions FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
ALTER TABLE app_private.support_reports ADD COLUMN redacted_at timestamptz, ADD COLUMN message_digest text,
  ADD COLUMN redaction_id uuid REFERENCES app_private.customer_rights_support_redactions(id) ON DELETE RESTRICT,
  ADD CONSTRAINT support_redaction_shape CHECK(((redacted_at IS NULL AND message_digest IS NULL AND redaction_id IS NULL)
    OR redacted_at IS NOT NULL AND isfinite(redacted_at) AND redacted_at=updated_at AND status='resolved'
      AND message='[Support text redacted after reviewed retention.]' AND message_digest ~ '^[a-f0-9]{64}$' AND message_digest IS NOT NULL AND redaction_id IS NOT NULL) IS TRUE);
ALTER TABLE app_private.support_events ADD COLUMN redacted_at timestamptz, ADD COLUMN text_digest text,
  ADD COLUMN redaction_id uuid REFERENCES app_private.customer_rights_support_redactions(id) ON DELETE RESTRICT,
  ADD CONSTRAINT support_event_redaction_shape CHECK(((redacted_at IS NULL AND text_digest IS NULL AND redaction_id IS NULL)
    OR redacted_at IS NOT NULL AND isfinite(redacted_at) AND redacted_at>=created_at AND kind IN('reply','customer_reply')
      AND text='[Support text redacted after reviewed retention.]' AND text_digest ~ '^[a-f0-9]{64}$' AND text_digest IS NOT NULL AND redaction_id IS NOT NULL) IS TRUE);
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('rights.redact_support','security','member','cofounder',true);
-- Caller holds staff then customer then request/report locks. Recorded holds are checked across ALL deletion requests,
-- even terminal ones. An unreviewed active deletion request blocks; external/unrecorded lawful exceptions require real human review.
CREATE FUNCTION app_private.require_support_redaction_policy(p_request app_private.customer_rights_requests,p_policy bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE selected app_private.customer_rights_retention_events; observed timestamptz:=clock_timestamp();
BEGIN
  SELECT * INTO selected FROM app_private.customer_rights_retention_events WHERE request_id=p_request.id ORDER BY policy_version DESC LIMIT 1;
  IF p_request.request_type<>'delete' OR p_request.status<>'reviewing' OR p_request.review_reference IS NULL OR p_request.review_due_at IS NULL
    OR selected.id IS NULL OR selected.policy_version<>p_policy OR selected.legal_hold OR selected.retention_due_at IS NULL OR selected.retention_due_at>observed
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_requests r LEFT JOIN LATERAL (
      SELECT e.legal_hold,e.retention_due_at FROM app_private.customer_rights_retention_events e WHERE e.request_id=r.id ORDER BY e.policy_version DESC LIMIT 1
    ) p ON true WHERE r.customer_id=p_request.customer_id AND r.request_type='delete'
      AND (p.legal_hold IS TRUE OR p.retention_due_at>observed OR r.status IN('received','reviewing') AND p.retention_due_at IS NULL)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reviewed due retention and no applicable recorded hold required'; END IF;
END;
$function$;
CREATE FUNCTION app_private.rights_support_target_projection(p_report app_private.support_reports)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.support_summary(p_report)-'assignedTo'||jsonb_build_object('redactedAt',p_report.redacted_at,
    'replyCount',(SELECT count(*) FROM (SELECT 1 FROM app_private.support_events WHERE report_id=p_report.id AND kind IN('reply','customer_reply') LIMIT 201) bounded));
$function$;
CREATE FUNCTION app_private.rights_support_redaction_projection(p_row app_private.customer_rights_support_redactions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_row.id,'requestVersion',p_row.request_version,'policyVersion',p_row.policy_version,
    'reportId',p_row.report_id,'previousVersion',p_row.previous_version,'version',p_row.resulting_version,
    'messageDigest',p_row.message_digest,'repliesDigest',p_row.replies_digest,'replyCount',p_row.reply_count,
    'reviewReference',p_row.review_reference,'lawfulBasisReference',p_row.lawful_basis_reference,'createdAt',p_row.created_at);
$function$;
-- A pending immutable receipt is necessary but insufficient: its deferred guard requires all text changes at COMMIT.
CREATE OR REPLACE FUNCTION app_private.guard_support_report()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE receipt app_private.customer_rights_support_redactions;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.redacted_at IS NOT NULL OR NEW.message_digest IS NOT NULL OR NEW.redaction_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support starts without redaction evidence'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP<>'UPDATE' OR OLD.redacted_at IS NOT NULL OR NEW.id IS DISTINCT FROM OLD.id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.category IS DISTINCT FROM OLD.category OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.version<>OLD.version+1
    OR NEW.updated_at<OLD.updated_at OR NEW.updated_at>clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support history/redacted report retained'; END IF;
  IF NEW.redaction_id IS NULL THEN
    IF NEW.message IS DISTINCT FROM OLD.message OR NEW.message_digest IS NOT NULL OR NEW.redacted_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Original support text retained'; END IF;
  ELSE
    SELECT * INTO receipt FROM app_private.customer_rights_support_redactions WHERE id=NEW.redaction_id AND report_id=OLD.id;
    IF current_setting('role') IS DISTINCT FROM 'stratum_rights' OR receipt.id IS NULL OR receipt.previous_version<>OLD.version
      OR receipt.resulting_version<>NEW.version OR receipt.created_at IS DISTINCT FROM NEW.updated_at OR NEW.redacted_at IS DISTINCT FROM receipt.created_at
      OR OLD.status<>'resolved' OR OLD.category='billing' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
      OR NEW.message<>'[Support text redacted after reviewed retention.]' OR NEW.message_digest IS DISTINCT FROM receipt.message_digest
      OR receipt.message_digest<>encode(sha256(convert_to(OLD.message,'UTF8')),'hex') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact one-way support redaction required'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER support_report_insert BEFORE INSERT ON app_private.support_reports FOR EACH ROW EXECUTE FUNCTION app_private.guard_support_report();
CREATE FUNCTION app_private.guard_support_event_redaction()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE report app_private.support_reports; receipt app_private.customer_rights_support_redactions;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support evidence cannot be deleted'; END IF;
  SELECT * INTO report FROM app_private.support_reports WHERE id=NEW.report_id;
  IF TG_OP='INSERT' THEN
    IF report.redacted_at IS NOT NULL OR NEW.redacted_at IS NOT NULL OR NEW.text_digest IS NOT NULL OR NEW.redaction_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Redacted report cannot receive more text/history'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP<>'UPDATE' OR OLD.redacted_at IS NOT NULL OR OLD.text IS NULL OR NEW.redaction_id IS NULL
    OR (to_jsonb(NEW)-ARRAY['text','text_digest','redacted_at','redaction_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['text','text_digest','redacted_at','redaction_id']) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support evidence remains immutable'; END IF;
  SELECT * INTO receipt FROM app_private.customer_rights_support_redactions WHERE id=NEW.redaction_id AND report_id=OLD.report_id;
  IF current_setting('role') IS DISTINCT FROM 'stratum_rights' OR receipt.id IS NULL OR NEW.redacted_at IS DISTINCT FROM receipt.created_at
    OR NEW.text<>'[Support text redacted after reviewed retention.]' OR NEW.text_digest IS DISTINCT FROM encode(sha256(convert_to(OLD.text,'UTF8')),'hex') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact one-way support reply redaction required'; END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER support_events_immutable ON app_private.support_events;
CREATE TRIGGER support_events_immutable BEFORE INSERT OR UPDATE OR DELETE ON app_private.support_events FOR EACH ROW EXECUTE FUNCTION app_private.guard_support_event_redaction();
CREATE FUNCTION app_private.guard_support_redaction_receipt()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.customer_rights_requests; report app_private.support_reports; digest_value text; replies integer;
BEGIN
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=NEW.request_id;
  SELECT * INTO report FROM app_private.support_reports WHERE id=NEW.report_id;
  PERFORM app_private.require_support_redaction_policy(target,NEW.policy_version);
  IF target.id IS NULL OR report.id IS NULL OR report.customer_id<>target.customer_id OR target.version<>NEW.request_version
    OR report.status<>'resolved' OR report.category='billing' OR NEW.created_at<target.updated_at OR NEW.created_at>clock_timestamp()
    OR NOT EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications v WHERE v.challenge_id=NEW.challenge_id AND v.user_id=NEW.actor_id
      AND v.operation='rights.redact_support' AND v.target_key=NEW.request_id::text AND v.membership_command_digest=NEW.command_digest
      AND v.verified_at>NEW.created_at-interval '60 seconds' AND v.verified_at<=NEW.created_at AND v.expires_at>NEW.created_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact reviewed support redaction receipt required'; END IF;
  IF TG_WHEN='BEFORE' THEN
    IF report.redacted_at IS NOT NULL OR report.version<>NEW.previous_version OR NEW.created_at<report.updated_at
      OR NEW.message_digest<>encode(sha256(convert_to(report.message,'UTF8')),'hex') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Original report digest/version required'; END IF;
    SELECT count(*),encode(sha256(convert_to(COALESCE(jsonb_agg(jsonb_build_object('id',id,'version',resulting_version,
      'digest',encode(sha256(convert_to(text,'UTF8')),'hex')) ORDER BY id),'[]'::jsonb)::text,'UTF8')),'hex') INTO replies,digest_value
      FROM app_private.support_events WHERE report_id=report.id AND kind IN('reply','customer_reply');
  ELSE
    IF report.version<>NEW.resulting_version OR report.redaction_id IS DISTINCT FROM NEW.id OR report.redacted_at IS DISTINCT FROM NEW.created_at
      OR report.message_digest IS DISTINCT FROM NEW.message_digest OR report.message<>'[Support text redacted after reviewed retention.]'
      OR EXISTS(SELECT 1 FROM app_private.support_events WHERE report_id=report.id AND kind IN('reply','customer_reply')
        AND (redaction_id IS DISTINCT FROM NEW.id OR redacted_at IS DISTINCT FROM NEW.created_at OR text_digest IS NULL
          OR text<>'[Support text redacted after reviewed retention.]')) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='All retained support text must be redacted together'; END IF;
    SELECT count(*),encode(sha256(convert_to(COALESCE(jsonb_agg(jsonb_build_object('id',id,'version',resulting_version,
      'digest',text_digest) ORDER BY id),'[]'::jsonb)::text,'UTF8')),'hex') INTO replies,digest_value
      FROM app_private.support_events WHERE report_id=report.id AND kind IN('reply','customer_reply');
  END IF;
  IF replies<>NEW.reply_count OR digest_value<>NEW.replies_digest THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact reply digest inventory required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rights_support_redaction_insert BEFORE INSERT ON app_private.customer_rights_support_redactions FOR EACH ROW EXECUTE FUNCTION app_private.guard_support_redaction_receipt();
CREATE CONSTRAINT TRIGGER rights_support_redaction_commit AFTER INSERT ON app_private.customer_rights_support_redactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.guard_support_redaction_receipt();
-- Keep the existing shared thread shape plus an explicit customer-safe redaction instant; no digest/actor disclosure.
CREATE OR REPLACE FUNCTION app_private.support_thread_projection(p_report app_private.support_reports,p_after uuid,p_staff boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE cursor_version bigint; entries jsonb; more boolean; next_id uuid; summary jsonb;
BEGIN
  IF p_after IS NOT NULL THEN
    SELECT resulting_version INTO cursor_version FROM app_private.support_events WHERE id=p_after AND report_id=p_report.id;
    IF cursor_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-report thread cursor required'; END IF;
  END IF;
  WITH candidates AS (SELECT e FROM app_private.support_events e WHERE report_id=p_report.id
    AND (p_after IS NULL OR resulting_version<cursor_version) ORDER BY resulting_version DESC LIMIT 31),
    visible AS (SELECT e FROM candidates ORDER BY (e).resulting_version DESC LIMIT 30)
  SELECT COALESCE((SELECT jsonb_agg(app_private.support_event_projection(e) ORDER BY (e).resulting_version DESC) FROM visible),'[]'::jsonb),
    (SELECT count(*)>30 FROM candidates),(SELECT (e).id FROM visible ORDER BY (e).resulting_version LIMIT 1) INTO entries,more,next_id;
  summary:=app_private.support_summary(p_report);
  IF NOT p_staff THEN summary:=summary-'assignedTo'; END IF;
  RETURN summary||jsonb_build_object('state','thread','message',p_report.message,'redactedAt',p_report.redacted_at,
    'entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
ALTER FUNCTION app_private.rights_read(text,uuid,uuid,jsonb) RENAME TO rights_read_retention_core;
ALTER FUNCTION app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO rights_change_retention_core;
REVOKE ALL ON FUNCTION app_private.rights_read_retention_core(text,uuid,uuid,jsonb),app_private.rights_change_retention_core(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE FUNCTION app_private.rights_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb; report app_private.support_reports; own_id uuid; cursor_id uuid; cursor_time timestamptz; entries jsonb; more boolean; next_id uuid;
BEGIN
  IF p_command->>'kind' NOT IN('redaction_target','redactions') OR p_command->>'kind' IS NULL THEN
    RETURN app_private.rights_read_retention_core(p_handle,p_actor,p_session,p_command); END IF;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>512 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>3
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact support redaction read required'; END IF;
  own_id:=(p_command->>'id')::uuid;
  reply:=app_private.rights_read_retention_core(p_handle,p_actor,p_session,jsonb_build_object('kind','record','id',own_id,'after',NULL));
  IF reply->>'requestType'<>'delete' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Deletion review scope required'; END IF;
  IF p_command->>'kind'='redaction_target' THEN
    IF NOT(p_command ?& ARRAY['kind','id','reportId']) OR jsonb_typeof(p_command->'reportId') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact same-customer report required'; END IF;
    SELECT r.* INTO report FROM app_private.support_reports r JOIN app_private.customer_rights_requests q ON q.customer_id=r.customer_id
      WHERE q.id=own_id AND r.id=(p_command->>'reportId')::uuid FOR UPDATE OF r;
    IF report.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned report unavailable'; END IF;
    PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
    RETURN jsonb_build_object('state','redaction_target','record',reply,'report',app_private.rights_support_target_projection(report));
  END IF;
  IF NOT(p_command ?& ARRAY['kind','id','after']) OR jsonb_typeof(p_command->'after') NOT IN('null','string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact same-request redaction cursor required'; END IF;
  cursor_id:=(p_command->>'after')::uuid;
  IF cursor_id IS NOT NULL THEN
    SELECT created_at INTO cursor_time FROM app_private.customer_rights_support_redactions WHERE request_id=own_id AND id=cursor_id;
    IF cursor_time IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-request redaction cursor required'; END IF;
  END IF;
  WITH candidates AS (SELECT e FROM app_private.customer_rights_support_redactions e WHERE request_id=own_id
    AND (cursor_id IS NULL OR (created_at,id)<(cursor_time,cursor_id)) ORDER BY created_at DESC,id DESC LIMIT 31),
    visible AS (SELECT e FROM candidates ORDER BY (e).created_at DESC,(e).id DESC LIMIT 30)
  SELECT COALESCE((SELECT jsonb_agg(app_private.rights_support_redaction_projection(e) ORDER BY (e).created_at DESC,(e).id DESC) FROM visible),'[]'::jsonb),
    (SELECT count(*)>30 FROM candidates),(SELECT (e).id FROM visible ORDER BY (e).created_at,(e).id LIMIT 1) INTO entries,more,next_id;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','redactions','id',own_id,'version',reply->'version','entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
CREATE FUNCTION app_private.rights_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.customer_rights_requests; report app_private.support_reports;
  changed app_private.support_reports; receipt app_private.customer_rights_support_redactions; own_id uuid; target_customer uuid; chosen_report_id uuid;
  expected bigint; policy_expected bigint; report_expected bigint; reference_value text; lawful_reference text; verified timestamptz; observed timestamptz; digest_value text; replies integer; replies_digest text;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'redact_support' THEN RETURN app_private.rights_change_retention_core(p_handle,p_actor,p_session,p_command,p_challenge,p_factor); END IF;
  own_session:=app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>8
    OR NOT(p_command ?& ARRAY['kind','id','version','policyVersion','reportId','reportVersion','reviewReference','lawfulBasisReference'])
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'reportId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$'
    OR jsonb_typeof(p_command->'policyVersion') IS DISTINCT FROM 'number' OR p_command->>'policyVersion' !~ '^[1-9][0-9]{0,14}$'
    OR jsonb_typeof(p_command->'reportVersion') IS DISTINCT FROM 'number' OR p_command->>'reportVersion' !~ '^[1-9][0-9]{0,14}$'
    OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'lawfulBasisReference') IS DISTINCT FROM 'string'
    OR EXISTS(SELECT 1 FROM unnest(ARRAY[p_command->>'reviewReference',p_command->>'lawfulBasisReference']) AS refs(value)
      WHERE length(btrim(value)) NOT BETWEEN 1 AND 200 OR value<>btrim(value) OR value ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed support redaction command required'; END IF;
  own_id:=(p_command->>'id')::uuid; chosen_report_id:=(p_command->>'reportId')::uuid; expected:=(p_command->>'version')::bigint;
  policy_expected:=(p_command->>'policyVersion')::bigint; report_expected:=(p_command->>'reportVersion')::bigint;
  reference_value:=p_command->>'reviewReference'; lawful_reference:=p_command->>'lawfulBasisReference';
  SELECT customer_id INTO target_customer FROM app_private.customer_rights_requests WHERE id=own_id;
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights request unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=own_id FOR UPDATE;
  SELECT r.* INTO report FROM app_private.support_reports r WHERE r.id=chosen_report_id AND r.customer_id=target_customer FOR UPDATE;
  PERFORM app_private.require_support_redaction_policy(target,policy_expected);
  IF target.version<>expected OR report.id IS NULL OR report.version<>report_expected OR report_expected>=999999999999999
    OR report.redacted_at IS NOT NULL OR report.status<>'resolved' OR report.category='billing' OR reference_value=lawful_reference OR reference_value=target.review_reference
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_events WHERE request_id=own_id AND review_reference=reference_value)
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_retention_events WHERE request_id=own_id AND review_reference=reference_value)
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_support_redactions WHERE request_id=own_id AND review_reference=reference_value) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current resolved non-billing report and distinct reviewed evidence required'; END IF;
  -- Bound all history work, not just the text subset. Larger reports need a separately designed reviewed workflow.
  IF (SELECT count(*) FROM (SELECT 1 FROM app_private.support_events WHERE support_events.report_id=report.id LIMIT 201) bounded)>200 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Support redaction history exceeds atomic bound'; END IF;
  PERFORM 1 FROM app_private.support_events WHERE support_events.report_id=report.id ORDER BY id FOR UPDATE;
  SELECT count(*),encode(sha256(convert_to(COALESCE(jsonb_agg(jsonb_build_object('id',id,'version',resulting_version,
    'digest',encode(sha256(convert_to(text,'UTF8')),'hex')) ORDER BY id),'[]'::jsonb)::text,'UTF8')),'hex') INTO replies,replies_digest
    FROM app_private.support_events WHERE support_events.report_id=report.id AND kind IN('reply','customer_reply');
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor AND verified_at IS NOT NULL
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own support redaction verification required'; END IF;
  digest_value:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'rights.redact_support',own_id::text,verified,verified+interval '5 minutes',digest_value);
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' OR observed<target.updated_at OR observed<report.updated_at
    OR EXISTS(SELECT 1 FROM app_private.support_events WHERE support_events.report_id=report.id AND created_at>observed) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support redaction verification/clock unavailable'; END IF;
  INSERT INTO app_private.customer_rights_support_redactions(request_id,request_version,policy_version,report_id,previous_version,resulting_version,
    actor_id,challenge_id,command_digest,message_digest,replies_digest,reply_count,review_reference,lawful_basis_reference,created_at)
    VALUES(own_id,target.version,policy_expected,report.id,report.version,report.version+1,p_actor,p_challenge,digest_value,
      encode(sha256(convert_to(report.message,'UTF8')),'hex'),replies_digest,replies,reference_value,lawful_reference,observed) RETURNING * INTO receipt;
  UPDATE app_private.support_events SET text_digest=encode(sha256(convert_to(text,'UTF8')),'hex'),
    text='[Support text redacted after reviewed retention.]',redacted_at=observed,redaction_id=receipt.id
    WHERE support_events.report_id=report.id AND kind IN('reply','customer_reply');
  UPDATE app_private.support_reports SET message='[Support text redacted after reviewed retention.]',message_digest=receipt.message_digest,
    redacted_at=observed,redaction_id=receipt.id,version=version+1,updated_at=observed WHERE id=report.id RETURNING * INTO changed;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'rights.redact_support',own_id,'committed',jsonb_build_object('version',target.version,'reportVersion',changed.version,'replyCount',replies));
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','support_redacted','operation','redact_support','record',app_private.rights_summary(target),
    'report',app_private.rights_support_target_projection(changed),'redaction',app_private.rights_support_redaction_projection(receipt));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_support_redaction_policy(app_private.customer_rights_requests,bigint),
  app_private.rights_support_target_projection(app_private.support_reports),app_private.rights_support_redaction_projection(app_private.customer_rights_support_redactions),
  app_private.guard_support_event_redaction(),app_private.guard_support_redaction_receipt(),app_private.rights_read(text,uuid,uuid,jsonb),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
