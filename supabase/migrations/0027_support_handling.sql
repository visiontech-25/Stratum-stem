-- After0026/grants0041, role0042. Extend existing support reports; NOT RUN, 2026-11-10.
-- No email/outbox/provider/rights fulfillment authority. Customer capability still has nine signatures.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.support_reports ADD CONSTRAINT support_version_bounds CHECK(version BETWEEN 1 AND 999999999999999),
  ADD CONSTRAINT support_finite_clocks CHECK(isfinite(created_at) AND isfinite(updated_at) AND updated_at>=created_at);
CREATE INDEX support_staff_queue ON app_private.support_reports(status,created_at DESC,id DESC);
CREATE TABLE app_private.support_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), report_id uuid NOT NULL REFERENCES app_private.support_reports(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN('reply','customer_reply','status','assign')),
  text text CHECK(text IS NULL OR length(btrim(text)) BETWEEN 1 AND 4000 AND text=btrim(text) AND text !~ '[[:cntrl:]]'),
  actor_id uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  customer_actor uuid REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  challenge_id uuid UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  resulting_version bigint NOT NULL CHECK(resulting_version BETWEEN 2 AND 999999999999999),
  status text NOT NULL CHECK(status IN('open','in_progress','resolved')),
  assigned_to uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  previous_status text NOT NULL CHECK(previous_status IN('open','in_progress','resolved')),
  previous_assigned_to uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK(isfinite(created_at)),
  UNIQUE(report_id,resulting_version),
  CHECK((kind IN('reply','customer_reply'))=(text IS NOT NULL)),
  CHECK((kind='customer_reply' AND customer_actor IS NOT NULL AND actor_id IS NULL AND challenge_id IS NULL)
    OR (kind<>'customer_reply' AND customer_actor IS NULL AND actor_id IS NOT NULL AND challenge_id IS NOT NULL))
);
CREATE INDEX support_thread_history ON app_private.support_events(report_id,resulting_version DESC);
ALTER TABLE app_private.support_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.support_events FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support;
CREATE TRIGGER support_events_immutable BEFORE UPDATE OR DELETE ON app_private.support_events FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER support_events_no_truncate BEFORE TRUNCATE ON app_private.support_events FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
CREATE FUNCTION app_private.guard_support_report()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP<>'UPDATE' OR NEW.id IS DISTINCT FROM OLD.id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.category IS DISTINCT FROM OLD.category OR NEW.message IS DISTINCT FROM OLD.message OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at OR NEW.updated_at>clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support ownership/original evidence retained'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER support_report_history BEFORE UPDATE OR DELETE ON app_private.support_reports FOR EACH ROW EXECUTE FUNCTION app_private.guard_support_report();
CREATE TRIGGER support_report_no_truncate BEFORE TRUNCATE ON app_private.support_reports FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('support.status','security','member','cofounder',true),('support.assign','security','member','cofounder',true),('support.reply','security','member','cofounder',true);
-- Explicit support checks below also permit assigned-purpose staff. These entries bind replay evidence, not generic staff grants.
CREATE FUNCTION app_private.support_actor_allowed(p_actor uuid,p_write boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT EXISTS(SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR ((NOT p_write OR p.role='editor') AND EXISTS(
      SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section IN('customers','inquiries')))));
$function$;
CREATE FUNCTION app_private.require_support_actor(p_handle text,p_actor uuid,p_session uuid,p_write boolean)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_support' OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_support','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  IF NOT app_private.support_actor_allowed(p_actor,p_write) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current support purpose required'; END IF;
  RETURN app_private.require_live_staff_session(p_handle,p_actor,p_session);
END;
$function$;
CREATE FUNCTION app_private.support_report_visible(p_actor uuid,p_report app_private.support_reports)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT p_report.id IS NOT NULL AND app_private.support_actor_allowed(p_actor,false) AND (p_report.assigned_to IS NULL OR p_report.assigned_to=p_actor
    OR EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder'));
$function$;
CREATE FUNCTION app_private.support_summary(p_report app_private.support_reports)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_report.id,'version',p_report.version,'status',p_report.status,'category',p_report.category,
    'assignedTo',p_report.assigned_to,'createdAt',p_report.created_at,'updatedAt',p_report.updated_at);
$function$;
CREATE FUNCTION app_private.support_event_projection(p_event app_private.support_events)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_event.id,'kind',p_event.kind,'text',p_event.text,'version',p_event.resulting_version,'status',p_event.status,'createdAt',p_event.created_at);
$function$;
-- Shared bounded projection omits staff assignments for customers. No contact or private actor UUID is projected.
CREATE FUNCTION app_private.support_thread_projection(p_report app_private.support_reports,p_after uuid,p_staff boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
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
  RETURN summary||jsonb_build_object('state','thread','message',p_report.message,'entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
CREATE FUNCTION app_private.support_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE operation text; cursor_id uuid; cursor_row app_private.support_reports; target app_private.support_reports;
  entries jsonb; more boolean; next_id uuid; reply jsonb; target_customer uuid;
BEGIN
  PERFORM app_private.require_support_actor(p_handle,p_actor,p_session,false);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>512
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>3 OR NOT(p_command ?& ARRAY['kind','after'])
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'after') NOT IN('null','string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded support read required'; END IF;
  operation:=p_command->>'kind'; cursor_id:=(p_command->>'after')::uuid;
  IF operation='queue' AND jsonb_typeof(p_command->'status')='string' AND p_command->>'status' IN('open','in_progress','resolved') THEN
    IF cursor_id IS NOT NULL THEN
      SELECT * INTO cursor_row FROM app_private.support_reports WHERE id=cursor_id;
      IF NOT app_private.support_report_visible(p_actor,cursor_row) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Visible queue cursor required'; END IF;
    END IF;
    WITH candidates AS (SELECT r FROM app_private.support_reports r WHERE status=p_command->>'status'
      AND app_private.support_report_visible(p_actor,r) AND (cursor_id IS NULL OR (created_at,id)<(cursor_row.created_at,cursor_id))
      ORDER BY created_at DESC,id DESC LIMIT 31), visible AS (SELECT r FROM candidates ORDER BY (r).created_at DESC,(r).id DESC LIMIT 30)
    SELECT COALESCE((SELECT jsonb_agg(app_private.support_summary(r) ORDER BY (r).created_at DESC,(r).id DESC) FROM visible),'[]'::jsonb),
      (SELECT count(*)>30 FROM candidates),(SELECT (r).id FROM visible ORDER BY (r).created_at,(r).id LIMIT 1) INTO entries,more,next_id;
    reply:=jsonb_build_object('state','queue','status',p_command->>'status','entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
  ELSIF operation='thread' AND jsonb_typeof(p_command->'id')='string' THEN
    SELECT customer_id INTO target_customer FROM app_private.support_reports WHERE id=(p_command->>'id')::uuid;
    IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support unavailable'; END IF;
    -- Same order as customer operations: customer lock before customer/report row locks.
    PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
    SELECT * INTO target FROM app_private.support_reports WHERE id=(p_command->>'id')::uuid FOR UPDATE;
    IF NOT app_private.support_report_visible(p_actor,target) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support unavailable'; END IF;
    reply:=app_private.support_thread_projection(target,cursor_id,true);
  ELSE RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported support read'; END IF;
  PERFORM app_private.require_support_actor(p_handle,p_actor,p_session,false);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.support_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.support_reports; changed app_private.support_reports;
  event app_private.support_events; operation text; own_id uuid; expected bigint; target_customer uuid; cofounder boolean; assignee uuid;
  verified timestamptz; observed timestamptz; command_digest text; reply_text text;
BEGIN
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>20000
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ?& ARRAY['kind','id','version'])
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact versioned support change required'; END IF;
  operation:=p_command->>'kind'; own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint;
  IF operation NOT IN('status','assign','reply') OR expected>=999999999999999 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unsupported support change'; END IF;
  own_session:=app_private.require_support_actor(p_handle,p_actor,p_session,true);
  SELECT customer_id INTO target_customer FROM app_private.support_reports WHERE id=own_id;
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO target FROM app_private.support_reports WHERE id=own_id FOR UPDATE;
  cofounder:=EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND is_active AND membership_kind='cofounder');
  IF NOT app_private.support_report_visible(p_actor,target) OR target.version<>expected THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Support version/assignment changed'; END IF;
  IF operation='assign' THEN
    IF NOT(p_command ? 'assignedTo') OR jsonb_typeof(p_command->'assignedTo') NOT IN('string','null') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact assignment required'; END IF;
    assignee:=(p_command->>'assignedTo')::uuid;
    IF assignee IS NOT NULL AND NOT app_private.support_actor_allowed(assignee,true) OR assignee IS NOT DISTINCT FROM target.assigned_to
      OR NOT cofounder AND (target.assigned_to IS NOT NULL OR assignee IS DISTINCT FROM p_actor) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cofounder assignment or own unassigned claim required'; END IF;
  ELSE
    IF NOT cofounder AND target.assigned_to IS DISTINCT FROM p_actor THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Own assigned support required'; END IF;
    IF operation='status' THEN
      IF jsonb_typeof(p_command->'status') IS DISTINCT FROM 'string' OR p_command->>'status' NOT IN('open','in_progress','resolved')
        OR p_command->>'status'=target.status THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Distinct support status required'; END IF;
    ELSE
      reply_text:=p_command->>'text';
      IF jsonb_typeof(p_command->'text') IS DISTINCT FROM 'string' OR length(btrim(reply_text)) NOT BETWEEN 1 AND 4000
        OR reply_text<>btrim(reply_text) OR reply_text ~ '[[:cntrl:]]' OR target.status='resolved' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded reply on open support required'; END IF;
    END IF;
  END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor
    AND verified_at IS NOT NULL AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own support verification required'; END IF;
  command_digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'support.'||operation,own_id::text,verified,verified+interval '5 minutes',command_digest);
  PERFORM app_private.require_support_actor(p_handle,p_actor,p_session,true); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Support verification expired'; END IF;
  UPDATE app_private.support_reports SET version=version+1,updated_at=observed,
    status=CASE WHEN operation='status' THEN p_command->>'status' ELSE status END,
    assigned_to=CASE WHEN operation='assign' THEN assignee ELSE assigned_to END WHERE id=own_id RETURNING * INTO changed;
  INSERT INTO app_private.support_events(report_id,kind,text,actor_id,challenge_id,command_digest,resulting_version,status,assigned_to,previous_status,previous_assigned_to,created_at)
    VALUES(own_id,operation,reply_text,p_actor,p_challenge,command_digest,changed.version,changed.status,changed.assigned_to,target.status,target.assigned_to,observed) RETURNING * INTO event;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'support.'||operation,own_id,'committed',jsonb_build_object('version',changed.version));
  PERFORM app_private.require_support_actor(p_handle,p_actor,p_session,true);
  RETURN jsonb_build_object('state','committed','operation',operation,'record',app_private.support_summary(changed),'event',app_private.support_event_projection(event));
END;
$function$;
ALTER FUNCTION app_private.customer_read(text) RENAME TO customer_read_owned_history_core;
ALTER FUNCTION app_private.customer_support(text) RENAME TO customer_support_create_core;
REVOKE ALL ON FUNCTION app_private.customer_read_owned_history_core(text),app_private.customer_support_create_core(text) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support;
CREATE FUNCTION app_private.customer_read(p_payload text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE data jsonb; context app_private.customer_operation_contexts; target app_private.support_reports; reply jsonb;
BEGIN
  IF p_payload IS NULL OR octet_length(p_payload)>16384 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded customer read required'; END IF;
  data:=p_payload::jsonb;
  IF NOT(data ? 'thread') THEN RETURN app_private.customer_read_owned_history_core(p_payload); END IF;
  context:=app_private.consume_customer_operation('read');
  data:=app_private.customer_validate_payload(context,p_payload,ARRAY['kind','thread']);
  IF jsonb_typeof(data->'thread') IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(data->'thread'))<>2
    OR NOT((data->'thread') ?& ARRAY['id','after']) OR jsonb_typeof(data->'thread'->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(data->'thread'->'after') NOT IN('string','null') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned thread required'; END IF;
  PERFORM app_private.customer_require_owned(context,false);
  SELECT * INTO target FROM app_private.support_reports WHERE id=(data->'thread'->>'id')::uuid AND customer_id=context.user_id FOR UPDATE;
  IF target.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned support required'; END IF;
  reply:=app_private.support_thread_projection(target,(data->'thread'->>'after')::uuid,false);
  PERFORM app_private.require_live_customer(context.user_id,context.session_id,context.verified_email,context.expires_at);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.customer_support(p_payload text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE data jsonb; context app_private.customer_operation_contexts; target app_private.support_reports; observed timestamptz; expected bigint;
BEGIN
  IF p_payload IS NULL OR octet_length(p_payload)>16384 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded support request required'; END IF;
  data:=p_payload::jsonb;
  IF NOT(data ? 'id') THEN RETURN app_private.customer_support_create_core(p_payload); END IF;
  context:=app_private.consume_customer_operation('support');
  data:=app_private.customer_validate_payload(context,p_payload,ARRAY['kind','requestId','id','version','message']);
  IF NOT app_private.customer_claim_request(context) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=context.user_id AND request_id=context.request_id); END IF;
  PERFORM app_private.customer_require_owned(context,false);
  IF jsonb_typeof(data->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(data->'version') IS DISTINCT FROM 'number'
    OR data->>'version' !~ '^[1-9][0-9]{0,14}$' OR jsonb_typeof(data->'message') IS DISTINCT FROM 'string'
    OR length(btrim(data->>'message')) NOT BETWEEN 10 AND 4000 OR data->>'message'<>btrim(data->>'message') OR data->>'message' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact bounded owned reply required'; END IF;
  expected:=(data->>'version')::bigint;
  SELECT * INTO target FROM app_private.support_reports WHERE id=(data->>'id')::uuid AND customer_id=context.user_id FOR UPDATE;
  IF target.id IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned support required'; END IF;
  IF target.version<>expected OR expected>=999999999999999 OR target.status='resolved' THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current open owned report required'; END IF;
  observed:=clock_timestamp();
  UPDATE app_private.support_reports SET version=version+1,updated_at=observed WHERE id=target.id;
  INSERT INTO app_private.support_events(report_id,kind,text,customer_actor,command_digest,resulting_version,status,assigned_to,previous_status,previous_assigned_to,created_at)
    VALUES(target.id,'customer_reply',data->>'message',context.user_id,context.digest,target.version+1,target.status,target.assigned_to,target.status,target.assigned_to,observed);
  RETURN app_private.customer_finish_request(context);
END;
$function$;
REVOKE ALL ON FUNCTION app_private.guard_support_report(),app_private.support_actor_allowed(uuid,boolean),app_private.require_support_actor(text,uuid,uuid,boolean),
  app_private.support_report_visible(uuid,app_private.support_reports),app_private.support_summary(app_private.support_reports),app_private.support_event_projection(app_private.support_events),
  app_private.support_thread_projection(app_private.support_reports,uuid,boolean),app_private.support_read(text,uuid,uuid,jsonb),app_private.support_change(text,uuid,uuid,jsonb,uuid,uuid),
  app_private.customer_read(text),app_private.customer_support(text)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
