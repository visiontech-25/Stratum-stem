-- After0027/grants0043, role0044; existing owned rights requests, NOT RUN, 2026-11-10.
-- Triage/review/decline only. No status-only completion, raw export, redaction, Auth deletion or provider claim.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.customer_rights_requests
  ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK(version BETWEEN 1 AND 999999999999999),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN assigned_to uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  ADD COLUMN review_reference text CHECK(review_reference IS NULL OR length(btrim(review_reference)) BETWEEN 1 AND 200 AND review_reference=btrim(review_reference) AND review_reference !~ '[[:cntrl:]]'),
  ADD COLUMN review_due_at timestamptz CHECK(review_due_at IS NULL OR isfinite(review_due_at)),
  ADD COLUMN decision_notice text CHECK(decision_notice IS NULL OR length(btrim(decision_notice)) BETWEEN 10 AND 2000 AND decision_notice=btrim(decision_notice) AND decision_notice !~ '[[:cntrl:]]'),
  ADD CONSTRAINT rights_finite_clocks CHECK(isfinite(created_at) AND isfinite(updated_at) AND updated_at>=created_at);
CREATE INDEX rights_staff_queue ON app_private.customer_rights_requests(status,created_at DESC,id DESC);
CREATE TABLE app_private.customer_rights_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES app_private.customer_rights_requests(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN('assign','review','decline')),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  previous_version bigint NOT NULL CHECK(previous_version BETWEEN 1 AND 999999999999998),
  resulting_version bigint NOT NULL CHECK(resulting_version=previous_version+1),
  previous_status text NOT NULL CHECK(previous_status IN('received','reviewing','completed','declined')),
  status text NOT NULL CHECK(status IN('received','reviewing','declined')),
  previous_assigned_to uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  assigned_to uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  review_reference text CHECK(review_reference IS NULL OR length(btrim(review_reference)) BETWEEN 1 AND 200 AND review_reference=btrim(review_reference) AND review_reference !~ '[[:cntrl:]]'),
  review_due_at timestamptz CHECK(review_due_at IS NULL OR isfinite(review_due_at)),
  decision_notice text CHECK(decision_notice IS NULL OR length(btrim(decision_notice)) BETWEEN 10 AND 2000 AND decision_notice=btrim(decision_notice) AND decision_notice !~ '[[:cntrl:]]'),
  created_at timestamptz NOT NULL CHECK(isfinite(created_at)),
  UNIQUE(request_id,resulting_version),
  CHECK((kind='assign' AND status=previous_status AND assigned_to IS DISTINCT FROM previous_assigned_to)
    OR (kind='review' AND status='reviewing' AND previous_status IN('received','reviewing') AND review_reference IS NOT NULL AND review_due_at IS NOT NULL AND review_due_at>created_at)
    OR (kind='decline' AND status='declined' AND previous_status='reviewing' AND review_reference IS NOT NULL AND decision_notice IS NOT NULL))
);
CREATE UNIQUE INDEX rights_distinct_review ON app_private.customer_rights_events(request_id,review_reference) WHERE kind IN('review','decline');
CREATE INDEX rights_event_history ON app_private.customer_rights_events(request_id,resulting_version DESC);
ALTER TABLE app_private.customer_rights_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_rights_events FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_rights;
CREATE TRIGGER rights_events_immutable BEFORE UPDATE OR DELETE ON app_private.customer_rights_events FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER rights_events_no_truncate BEFORE TRUNCATE ON app_private.customer_rights_events FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE FUNCTION app_private.guard_rights_request()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP<>'UPDATE' OR NEW.id IS DISTINCT FROM OLD.id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.request_type IS DISTINCT FROM OLD.request_type OR NEW.message IS DISTINCT FROM OLD.message OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at OR NEW.updated_at>clock_timestamp()
    OR OLD.status IN('completed','declined') OR NEW.status NOT IN('received','reviewing','declined') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights ownership/original evidence retained; no completion capability'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rights_request_history BEFORE UPDATE OR DELETE ON app_private.customer_rights_requests FOR EACH ROW EXECUTE FUNCTION app_private.guard_rights_request();
CREATE TRIGGER rights_request_no_truncate BEFORE TRUNCATE ON app_private.customer_rights_requests FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
-- Every changed version must retain an exact matching event before commit; no privileged status-only update.
CREATE FUNCTION app_private.require_rights_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM app_private.customer_rights_events e WHERE e.request_id=NEW.id AND e.previous_version=OLD.version
    AND e.resulting_version=NEW.version AND e.previous_status=OLD.status AND e.status=NEW.status
    AND e.previous_assigned_to IS NOT DISTINCT FROM OLD.assigned_to AND e.assigned_to IS NOT DISTINCT FROM NEW.assigned_to
    AND e.review_reference IS NOT DISTINCT FROM NEW.review_reference AND e.review_due_at IS NOT DISTINCT FROM NEW.review_due_at
    AND e.decision_notice IS NOT DISTINCT FROM NEW.decision_notice AND e.created_at=NEW.updated_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained rights event required'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER rights_version_event AFTER UPDATE ON app_private.customer_rights_requests DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.require_rights_event();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('rights.assign','security','member','cofounder',true),('rights.review','security','member','cofounder',true),('rights.decline','security','member','cofounder',true);
-- Fixed policy rows reference replay evidence only; no generic rights binder or consumer is granted.
CREATE FUNCTION app_private.require_rights_actor(p_handle text,p_actor uuid,p_session uuid)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_rights' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_rights','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current admitted cofounder required'; END IF;
  RETURN app_private.require_live_staff_session(p_handle,p_actor,p_session);
END;
$function$;
CREATE FUNCTION app_private.rights_summary(p_request app_private.customer_rights_requests)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_request.id,'version',p_request.version,'requestType',p_request.request_type,'status',p_request.status,
    'assignedTo',p_request.assigned_to,'createdAt',p_request.created_at,'updatedAt',p_request.updated_at);
$function$;
CREATE FUNCTION app_private.rights_event_projection(p_event app_private.customer_rights_events)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_event.id,'kind',p_event.kind,'version',p_event.resulting_version,'status',p_event.status,
    'assignedTo',p_event.assigned_to,'reviewReference',p_event.review_reference,'reviewDueAt',p_event.review_due_at,
    'decisionNotice',p_event.decision_notice,'createdAt',p_event.created_at);
$function$;
CREATE FUNCTION app_private.rights_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE cursor_id uuid; cursor_row app_private.customer_rights_requests; target app_private.customer_rights_requests;
  target_customer uuid; cursor_version bigint; entries jsonb; more boolean; next_id uuid; reply jsonb;
BEGIN
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>512
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','after'])
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'after') NOT IN('null','string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded rights read required'; END IF;
  cursor_id:=(p_command->>'after')::uuid;
  IF p_command->>'kind'='queue' AND jsonb_typeof(p_command->'status')='string' AND p_command->>'status' IN('received','reviewing','completed','declined') THEN
    IF cursor_id IS NOT NULL THEN
      SELECT * INTO cursor_row FROM app_private.customer_rights_requests WHERE id=cursor_id;
      IF cursor_row.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Native queue cursor required'; END IF;
    END IF;
    WITH candidates AS (SELECT r FROM app_private.customer_rights_requests r WHERE status=p_command->>'status'
      AND (cursor_id IS NULL OR (created_at,id)<(cursor_row.created_at,cursor_id)) ORDER BY created_at DESC,id DESC LIMIT 31),
      visible AS (SELECT r FROM candidates ORDER BY (r).created_at DESC,(r).id DESC LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(app_private.rights_summary(r) ORDER BY (r).created_at DESC,(r).id DESC) FROM visible),'[]'::jsonb),
      (SELECT count(*)>30 FROM candidates),(SELECT (r).id FROM visible ORDER BY (r).created_at,(r).id LIMIT 1) INTO entries,more,next_id;
    reply:=jsonb_build_object('state','queue','status',p_command->>'status','entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
  ELSIF p_command->>'kind'='record' AND jsonb_typeof(p_command->'id')='string' THEN
    SELECT customer_id INTO target_customer FROM app_private.customer_rights_requests WHERE id=(p_command->>'id')::uuid;
    IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights request unavailable'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
    SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=(p_command->>'id')::uuid FOR UPDATE;
    IF cursor_id IS NOT NULL THEN
      SELECT resulting_version INTO cursor_version FROM app_private.customer_rights_events WHERE id=cursor_id AND request_id=target.id;
      IF cursor_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-request history cursor required'; END IF;
    END IF;
    WITH candidates AS (SELECT e FROM app_private.customer_rights_events e WHERE request_id=target.id
      AND (cursor_id IS NULL OR resulting_version<cursor_version) ORDER BY resulting_version DESC LIMIT 31),
      visible AS (SELECT e FROM candidates ORDER BY (e).resulting_version DESC LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(app_private.rights_event_projection(e) ORDER BY (e).resulting_version DESC) FROM visible),'[]'::jsonb),
      (SELECT count(*)>30 FROM candidates),(SELECT (e).id FROM visible ORDER BY (e).resulting_version LIMIT 1) INTO entries,more,next_id;
    reply:=app_private.rights_summary(target)||jsonb_build_object('state','record','message',target.message,'reviewReference',target.review_reference,
      'reviewDueAt',target.review_due_at,'decisionNotice',target.decision_notice,'entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
  ELSE RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported rights read'; END IF;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.rights_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.customer_rights_requests; changed app_private.customer_rights_requests;
  event app_private.customer_rights_events; operation text; own_id uuid; expected bigint; target_customer uuid;
  assignee uuid; reference_value text; due_at timestamptz; notice text; verified timestamptz; observed timestamptz; command_digest text;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>10000
    OR NOT(p_command ?& ARRAY['kind','id','version']) OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact versioned rights command required'; END IF;
  operation:=p_command->>'kind'; own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint;
  IF operation NOT IN('assign','review','decline') OR expected>=999999999999999 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='No rights fulfillment capability'; END IF;
  own_session:=app_private.require_rights_actor(p_handle,p_actor,p_session);
  SELECT customer_id INTO target_customer FROM app_private.customer_rights_requests WHERE id=own_id;
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights request unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=own_id FOR UPDATE;
  IF target.version<>expected OR target.status IN('completed','declined') THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current unresolved rights version required'; END IF;
  assignee:=target.assigned_to; reference_value:=target.review_reference; due_at:=target.review_due_at; notice:=target.decision_notice;
  IF operation='assign' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ? 'assignedTo') OR jsonb_typeof(p_command->'assignedTo') NOT IN('null','string') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact assignment required'; END IF;
    assignee:=(p_command->>'assignedTo')::uuid;
    IF assignee IS NOT DISTINCT FROM target.assigned_to OR assignee IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM app_private.profiles WHERE id=assignee AND is_active AND membership_kind='cofounder') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Distinct current cofounder assignment required'; END IF;
  ELSE
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>5 OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string'
      OR length(btrim(p_command->>'reviewReference')) NOT BETWEEN 1 AND 200 OR p_command->>'reviewReference'<>btrim(p_command->>'reviewReference')
      OR p_command->>'reviewReference' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Genuine bounded review reference required'; END IF;
    reference_value:=p_command->>'reviewReference';
    IF reference_value IS NOT DISTINCT FROM target.review_reference OR EXISTS(SELECT 1 FROM app_private.customer_rights_events
      WHERE request_id=own_id AND review_reference=reference_value AND kind IN('review','decline')) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Distinct retained review reference required'; END IF;
    IF operation='review' THEN
      IF jsonb_typeof(p_command->'dueAt') IS DISTINCT FROM 'string' OR length(p_command->>'dueAt')>64
        OR p_command->>'dueAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit offset-aware reviewed due instant required'; END IF;
      due_at:=(p_command->>'dueAt')::timestamptz; notice:=NULL;
      IF NOT isfinite(due_at) OR due_at<=clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Finite future reviewed due instant required'; END IF;
    ELSE
      IF target.status<>'reviewing' OR jsonb_typeof(p_command->'notice') IS DISTINCT FROM 'string' OR length(btrim(p_command->>'notice')) NOT BETWEEN 10 AND 2000
        OR p_command->>'notice'<>btrim(p_command->>'notice') OR p_command->>'notice' ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed decline with bounded notice required'; END IF;
      notice:=p_command->>'notice';
    END IF;
  END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor AND verified_at IS NOT NULL
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own rights verification required'; END IF;
  command_digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'rights.'||operation,own_id::text,verified,verified+interval '5 minutes',command_digest);
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' OR operation='review' AND due_at<=observed THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights verification/review clock expired'; END IF;
  UPDATE app_private.customer_rights_requests SET version=version+1,updated_at=observed,assigned_to=assignee,review_reference=reference_value,
    review_due_at=due_at,decision_notice=notice,status=CASE WHEN operation='review' THEN 'reviewing' WHEN operation='decline' THEN 'declined' ELSE status END
    WHERE id=own_id RETURNING * INTO changed;
  INSERT INTO app_private.customer_rights_events(request_id,kind,actor_id,challenge_id,command_digest,previous_version,resulting_version,previous_status,status,
    previous_assigned_to,assigned_to,review_reference,review_due_at,decision_notice,created_at)
    VALUES(own_id,operation,p_actor,p_challenge,command_digest,target.version,changed.version,target.status,changed.status,
      target.assigned_to,changed.assigned_to,changed.review_reference,changed.review_due_at,changed.decision_notice,observed) RETURNING * INTO event;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'rights.'||operation,own_id,'committed',jsonb_build_object('version',changed.version));
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','committed','operation',operation,'record',app_private.rights_summary(changed),'event',app_private.rights_event_projection(event));
END;
$function$;
-- Owned rights history returns the reviewed plain notice, never private assignment/review/challenge evidence.
-- Same read signature and nine-entrypoint customer inventory; all other reads delegate unchanged.
ALTER FUNCTION app_private.customer_read(text) RENAME TO customer_read_support_history_core;
REVOKE ALL ON FUNCTION app_private.customer_read_support_history_core(text) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE FUNCTION app_private.customer_read(p_payload text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE data jsonb; context app_private.customer_operation_contexts; cursor_id uuid; cursor_time timestamptz;
  entries jsonb; more boolean; next_id uuid;
BEGIN
  IF p_payload IS NULL OR octet_length(p_payload)>16384 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded owned read required'; END IF;
  data:=p_payload::jsonb;
  IF data->'history'->>'scope' IS DISTINCT FROM 'rights' THEN RETURN app_private.customer_read_support_history_core(p_payload); END IF;
  context:=app_private.consume_customer_operation('read');
  data:=app_private.customer_validate_payload(context,p_payload,ARRAY['kind','history']);
  IF jsonb_typeof(data->'history') IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(data->'history'))<>2
    OR NOT((data->'history') ?& ARRAY['scope','after']) OR jsonb_typeof(data->'history'->'scope') IS DISTINCT FROM 'string'
    OR jsonb_typeof(data->'history'->'after') NOT IN('string','null') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned history required'; END IF;
  cursor_id:=(data->'history'->>'after')::uuid;
  IF cursor_id IS NOT NULL THEN
    SELECT created_at INTO cursor_time FROM app_private.customer_rights_requests WHERE id=cursor_id AND customer_id=context.user_id;
    IF cursor_time IS NULL OR NOT isfinite(cursor_time) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned rights cursor required'; END IF;
  END IF;
  WITH candidates AS (SELECT id,created_at,request_type,message,status,version,updated_at,decision_notice FROM app_private.customer_rights_requests
    WHERE customer_id=context.user_id AND (cursor_id IS NULL OR (created_at,id)<(cursor_time,cursor_id)) ORDER BY created_at DESC,id DESC LIMIT 31),
    visible AS (SELECT * FROM candidates ORDER BY created_at DESC,id DESC LIMIT 30)
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('kind','rights','id',id,'recordedAt',created_at,'requestType',request_type,'message',message,
    'status',status,'version',version,'updatedAt',updated_at,'decisionNotice',decision_notice) ORDER BY created_at DESC,id DESC) FROM visible),'[]'::jsonb),
    (SELECT count(*)>30 FROM candidates),(SELECT id FROM visible ORDER BY created_at,id LIMIT 1) INTO entries,more,next_id;
  PERFORM app_private.require_live_customer(context.user_id,context.session_id,context.verified_email,context.expires_at);
  RETURN jsonb_build_object('state','history','scope','rights','entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.customer_read(text) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
REVOKE ALL ON FUNCTION app_private.guard_rights_request(),app_private.require_rights_event(),app_private.require_rights_actor(text,uuid,uuid),
  app_private.rights_summary(app_private.customer_rights_requests),app_private.rights_event_projection(app_private.customer_rights_events),
  app_private.rights_read(text,uuid,uuid,jsonb),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
