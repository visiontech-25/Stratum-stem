-- After0030/grants0047. Genuine deletion retention/hold decisions only. NOT RUN, 2026-11-10.
-- Append-only effective policy; no raw-data redaction, request completion, Auth mutation or fabricated legal schedule.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.customer_rights_retention_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), request_id uuid NOT NULL REFERENCES app_private.customer_rights_requests(id) ON DELETE RESTRICT,
  request_version bigint NOT NULL CHECK(request_version BETWEEN 1 AND 999999999999999),
  policy_version bigint NOT NULL CHECK(policy_version BETWEEN 1 AND 999999999999999),
  kind text NOT NULL CHECK(kind IN('retention','hold')),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  review_reference text NOT NULL CHECK(length(btrim(review_reference)) BETWEEN 1 AND 200 AND review_reference=btrim(review_reference) AND review_reference !~ '[[:cntrl:]]'),
  retention_due_at timestamptz CHECK(retention_due_at IS NULL OR isfinite(retention_due_at)),
  retention_reference text CHECK(retention_reference IS NULL OR length(btrim(retention_reference)) BETWEEN 1 AND 200 AND retention_reference=btrim(retention_reference) AND retention_reference !~ '[[:cntrl:]]'),
  legal_hold boolean NOT NULL,
  hold_reference text CHECK(hold_reference IS NULL OR length(btrim(hold_reference)) BETWEEN 1 AND 200 AND hold_reference=btrim(hold_reference) AND hold_reference !~ '[[:cntrl:]]'),
  created_at timestamptz NOT NULL CHECK(isfinite(created_at)),
  UNIQUE(request_id,policy_version), UNIQUE(request_id,review_reference),
  CHECK((retention_due_at IS NULL)=(retention_reference IS NULL)),
  CHECK(NOT legal_hold OR hold_reference IS NOT NULL),
  CHECK(kind<>'retention' OR retention_reference=review_reference AND retention_due_at IS NOT NULL),
  CHECK(kind<>'hold' OR hold_reference IS NOT NULL AND hold_reference=review_reference)
);
CREATE INDEX rights_retention_history ON app_private.customer_rights_retention_events(request_id,policy_version DESC);
ALTER TABLE app_private.customer_rights_retention_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_rights_retention_events FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE TRIGGER rights_retention_immutable BEFORE UPDATE OR DELETE ON app_private.customer_rights_retention_events FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER rights_retention_no_truncate BEFORE TRUNCATE ON app_private.customer_rights_retention_events FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('rights.retention','security','member','cofounder',true),('rights.hold','security','member','cofounder',true);
CREATE FUNCTION app_private.rights_retention_projection(p_row app_private.customer_rights_retention_events)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_row.id,'requestVersion',p_row.request_version,'version',p_row.policy_version,'kind',p_row.kind,
    'reviewReference',p_row.review_reference,'retentionDueAt',p_row.retention_due_at,'retentionReference',p_row.retention_reference,
    'legalHold',p_row.legal_hold,'holdReference',p_row.hold_reference,'createdAt',p_row.created_at);
$function$;
-- Defense in depth: each policy event extends the latest exact state under staff/customer/request locks.
CREATE FUNCTION app_private.guard_rights_retention_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.customer_rights_requests; previous app_private.customer_rights_retention_events;
BEGIN
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=NEW.request_id;
  SELECT * INTO previous FROM app_private.customer_rights_retention_events WHERE request_id=NEW.request_id ORDER BY policy_version DESC LIMIT 1;
  IF target.id IS NULL OR target.request_type<>'delete' OR target.status<>'reviewing' OR NEW.request_version<>target.version
    OR NEW.policy_version<>COALESCE(previous.policy_version,0)+1 OR NEW.created_at<target.updated_at OR NEW.created_at>clock_timestamp()
    OR previous.id IS NOT NULL AND NEW.created_at<previous.created_at
    OR NEW.retention_due_at IS NOT NULL AND NEW.retention_due_at<target.created_at
    OR NOT EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications v WHERE v.challenge_id=NEW.challenge_id AND v.user_id=NEW.actor_id
      AND v.operation='rights.'||NEW.kind AND v.target_key=NEW.request_id::text AND v.membership_command_digest=NEW.command_digest
      AND v.verified_at>NEW.created_at-interval '60 seconds' AND v.verified_at<=NEW.created_at AND v.expires_at>NEW.created_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact current reviewed policy extension required'; END IF;
  IF NEW.kind='retention' THEN
    IF NEW.legal_hold IS DISTINCT FROM COALESCE(previous.legal_hold,false) OR NEW.hold_reference IS DISTINCT FROM previous.hold_reference THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retention cannot release a lawful hold'; END IF;
  ELSE
    IF NEW.legal_hold=COALESCE(previous.legal_hold,false) OR NEW.retention_due_at IS DISTINCT FROM previous.retention_due_at
      OR NEW.retention_reference IS DISTINCT FROM previous.retention_reference THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Hold must change only reviewed hold state'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rights_retention_insert BEFORE INSERT ON app_private.customer_rights_retention_events FOR EACH ROW EXECUTE FUNCTION app_private.guard_rights_retention_insert();
ALTER FUNCTION app_private.rights_read(text,uuid,uuid,jsonb) RENAME TO rights_read_data_core;
ALTER FUNCTION app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO rights_change_data_core;
REVOKE ALL ON FUNCTION app_private.rights_read_data_core(text,uuid,uuid,jsonb),app_private.rights_change_data_core(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE FUNCTION app_private.rights_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb; own_id uuid; cursor_id uuid; cursor_version bigint; policy app_private.customer_rights_retention_events;
  entries jsonb; more boolean; next_id uuid;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'retention_history' THEN
    reply:=app_private.rights_read_data_core(p_handle,p_actor,p_session,p_command);
    IF reply->>'state'='record' THEN
      SELECT * INTO policy FROM app_private.customer_rights_retention_events WHERE request_id=(p_command->>'id')::uuid ORDER BY policy_version DESC LIMIT 1;
      reply:=reply||jsonb_build_object('privacyPolicy',CASE WHEN policy.id IS NOT NULL THEN app_private.rights_retention_projection(policy) ELSE NULL END);
    END IF;
    PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session); RETURN reply;
  END IF;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>512 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>3
    OR NOT(p_command ?& ARRAY['kind','id','after']) OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'after') NOT IN('null','string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact retention-history command required'; END IF;
  own_id:=(p_command->>'id')::uuid; cursor_id:=(p_command->>'after')::uuid;
  reply:=app_private.rights_read_data_core(p_handle,p_actor,p_session,jsonb_build_object('kind','record','id',own_id,'after',NULL));
  IF cursor_id IS NOT NULL THEN
    SELECT policy_version INTO cursor_version FROM app_private.customer_rights_retention_events WHERE request_id=own_id AND id=cursor_id;
    IF cursor_version IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-request retention cursor required'; END IF;
  END IF;
  WITH candidates AS (SELECT e FROM app_private.customer_rights_retention_events e WHERE request_id=own_id
    AND (cursor_id IS NULL OR policy_version<cursor_version) ORDER BY policy_version DESC LIMIT 31),
    visible AS (SELECT e FROM candidates ORDER BY (e).policy_version DESC LIMIT 30)
  SELECT COALESCE((SELECT jsonb_agg(app_private.rights_retention_projection(e) ORDER BY (e).policy_version DESC) FROM visible),'[]'::jsonb),
    (SELECT count(*)>30 FROM candidates),(SELECT (e).id FROM visible ORDER BY (e).policy_version LIMIT 1) INTO entries,more,next_id;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','retention_history','id',own_id,'version',reply->'version','entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
CREATE FUNCTION app_private.rights_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.customer_rights_requests; previous app_private.customer_rights_retention_events;
  changed app_private.customer_rights_retention_events; target_customer uuid; own_id uuid; expected bigint; policy_expected bigint;
  operation text; reference_value text; due_value timestamptz; held boolean; hold_ref text; retention_ref text; verified timestamptz; observed timestamptz; digest_value text;
BEGIN
  IF p_command->>'kind' NOT IN('retention','hold') OR p_command->>'kind' IS NULL THEN RETURN app_private.rights_change_data_core(p_handle,p_actor,p_session,p_command,p_challenge,p_factor); END IF;
  own_session:=app_private.require_rights_actor(p_handle,p_actor,p_session);
  operation:=p_command->>'kind';
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>6
    OR NOT(p_command ?& ARRAY['kind','id','version','policyVersion','reviewReference']) OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$'
    OR jsonb_typeof(p_command->'policyVersion') IS DISTINCT FROM 'number' OR p_command->>'policyVersion' !~ '^(0|[1-9][0-9]{0,14})$'
    OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string' OR length(btrim(p_command->>'reviewReference')) NOT BETWEEN 1 AND 200
    OR p_command->>'reviewReference'<>btrim(p_command->>'reviewReference') OR p_command->>'reviewReference' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact genuine retention/hold review required'; END IF;
  own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint; policy_expected:=(p_command->>'policyVersion')::bigint;
  reference_value:=p_command->>'reviewReference';
  IF policy_expected>=999999999999999 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Safe policy version required'; END IF;
  SELECT customer_id INTO target_customer FROM app_private.customer_rights_requests WHERE id=own_id;
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights request unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=own_id FOR UPDATE;
  SELECT * INTO previous FROM app_private.customer_rights_retention_events WHERE request_id=own_id ORDER BY policy_version DESC LIMIT 1;
  IF target.request_type<>'delete' OR target.status<>'reviewing' OR target.version<>expected OR target.review_reference IS NULL OR target.review_due_at IS NULL
    OR COALESCE(previous.policy_version,0)<>policy_expected OR reference_value=target.review_reference
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_events WHERE request_id=own_id AND review_reference=reference_value)
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_retention_events WHERE request_id=own_id AND review_reference=reference_value) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current reviewed delete request/policy and distinct evidence required'; END IF;
  due_value:=previous.retention_due_at; held:=COALESCE(previous.legal_hold,false); hold_ref:=previous.hold_reference; retention_ref:=previous.retention_reference;
  IF operation='retention' THEN
    IF jsonb_typeof(p_command->'dueAt') IS DISTINCT FROM 'string' OR length(p_command->>'dueAt')>64
      OR p_command->>'dueAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Explicit reviewed retention instant required'; END IF;
    due_value:=(p_command->>'dueAt')::timestamptz; retention_ref:=reference_value;
    IF NOT isfinite(due_value) OR due_value<target.created_at THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Retention instant precedes request'; END IF;
  ELSE
    IF jsonb_typeof(p_command->'held') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed hold state required'; END IF;
    held:=(p_command->>'held')::boolean; hold_ref:=reference_value;
    IF held=COALESCE(previous.legal_hold,false) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Distinct hold state required'; END IF;
  END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor AND verified_at IS NOT NULL
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own privacy review required'; END IF;
  digest_value:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'rights.'||operation,own_id::text,verified,verified+interval '5 minutes',digest_value);
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Privacy review verification expired'; END IF;
  INSERT INTO app_private.customer_rights_retention_events(request_id,request_version,policy_version,kind,actor_id,challenge_id,command_digest,review_reference,
    retention_due_at,retention_reference,legal_hold,hold_reference,created_at)
    VALUES(own_id,target.version,policy_expected+1,operation,p_actor,p_challenge,digest_value,reference_value,due_value,retention_ref,held,hold_ref,observed) RETURNING * INTO changed;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'rights.'||operation,own_id,'committed',jsonb_build_object('version',target.version,'policyVersion',changed.policy_version,'held',changed.legal_hold));
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','retention_saved','operation',operation,'record',app_private.rights_summary(target),'policy',app_private.rights_retention_projection(changed));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.rights_retention_projection(app_private.customer_rights_retention_events),app_private.guard_rights_retention_insert(),
  app_private.rights_read(text,uuid,uuid,jsonb),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
