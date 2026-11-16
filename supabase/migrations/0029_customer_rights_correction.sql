-- After0028/grants0045; reviewed display-profile correction only. NOT RUN, 2026-11-10.
-- Preserve native Auth UUID/email, membership, consents/legal/payment identifiers; no export/delete/provider operation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.customer_rights_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL UNIQUE REFERENCES app_private.customer_rights_requests(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  previous_version bigint NOT NULL CHECK(previous_version BETWEEN 1 AND 999999999999998),
  resulting_version bigint NOT NULL CHECK(resulting_version=previous_version+1),
  previous_profile_version bigint NOT NULL CHECK(previous_profile_version BETWEEN 1 AND 999999999999998),
  profile_version bigint NOT NULL CHECK(profile_version=previous_profile_version+1),
  previous_profile_digest text NOT NULL CHECK(previous_profile_digest ~ '^[a-f0-9]{64}$'),
  profile_digest text NOT NULL CHECK(profile_digest ~ '^[a-f0-9]{64}$' AND profile_digest<>previous_profile_digest),
  review_reference text NOT NULL CHECK(length(btrim(review_reference)) BETWEEN 1 AND 200 AND review_reference=btrim(review_reference) AND review_reference !~ '[[:cntrl:]]'),
  decision_notice text NOT NULL CHECK(length(btrim(decision_notice)) BETWEEN 10 AND 2000 AND decision_notice=btrim(decision_notice) AND decision_notice !~ '[[:cntrl:]]'),
  created_at timestamptz NOT NULL CHECK(isfinite(created_at))
);
ALTER TABLE app_private.customer_rights_corrections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_rights_corrections FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE TRIGGER rights_corrections_immutable BEFORE UPDATE OR DELETE ON app_private.customer_rights_corrections FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER rights_corrections_no_truncate BEFORE TRUNCATE ON app_private.customer_rights_corrections FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('rights.correct','security','member','cofounder',true);
-- Existing exact version/event constraint remains, with one narrow atomic correction exception.
CREATE OR REPLACE FUNCTION app_private.guard_rights_request()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP<>'UPDATE' OR NEW.id IS DISTINCT FROM OLD.id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.request_type IS DISTINCT FROM OLD.request_type OR NEW.message IS DISTINCT FROM OLD.message OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at OR NEW.updated_at>clock_timestamp()
    OR OLD.status IN('completed','declined') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights ownership/original evidence retained'; END IF;
  IF NEW.status='completed' THEN
    IF OLD.status<>'reviewing' OR OLD.request_type<>'correction' OR NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
      OR NEW.review_due_at IS DISTINCT FROM OLD.review_due_at OR NOT EXISTS(SELECT 1 FROM app_private.customer_rights_corrections c
        WHERE c.request_id=NEW.id AND c.customer_id=NEW.customer_id AND c.previous_version=OLD.version AND c.resulting_version=NEW.version
        AND c.review_reference=NEW.review_reference AND c.decision_notice=NEW.decision_notice AND c.created_at=NEW.updated_at) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact actual correction evidence required'; END IF;
  ELSIF NEW.status NOT IN('received','reviewing','declined') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Unsupported rights state'; END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION app_private.require_rights_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF NEW.status='completed' THEN
    IF OLD.status<>'reviewing' OR NEW.request_type<>'correction' OR NOT EXISTS(SELECT 1 FROM app_private.customer_rights_corrections c
      WHERE c.request_id=NEW.id AND c.customer_id=NEW.customer_id AND c.previous_version=OLD.version AND c.resulting_version=NEW.version
      AND c.review_reference=NEW.review_reference AND c.decision_notice=NEW.decision_notice AND c.created_at=NEW.updated_at) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained atomic correction required'; END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM app_private.customer_rights_events e WHERE e.request_id=NEW.id AND e.previous_version=OLD.version
    AND e.resulting_version=NEW.version AND e.previous_status=OLD.status AND e.status=NEW.status
    AND e.previous_assigned_to IS NOT DISTINCT FROM OLD.assigned_to AND e.assigned_to IS NOT DISTINCT FROM NEW.assigned_to
    AND e.review_reference IS NOT DISTINCT FROM NEW.review_reference AND e.review_due_at IS NOT DISTINCT FROM NEW.review_due_at
    AND e.decision_notice IS NOT DISTINCT FROM NEW.decision_notice AND e.created_at=NEW.updated_at) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact retained rights event required'; END IF;
  RETURN NULL;
END;
$function$;
CREATE FUNCTION app_private.rights_profile_projection(p_customer app_private.customers)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('version',p_customer.version,'accountType',p_customer.account_type,'fullName',p_customer.full_name,'companyName',p_customer.company_name);
$function$;
CREATE FUNCTION app_private.rights_correction_projection(p_correction app_private.customer_rights_corrections)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_correction.id,'requestVersion',p_correction.resulting_version,'profileVersion',p_correction.profile_version,
    'profileDigest',p_correction.profile_digest,'reviewReference',p_correction.review_reference,'decisionNotice',p_correction.decision_notice,'createdAt',p_correction.created_at);
$function$;
-- A correction row must correspond to the actual native profile and completed request at commit.
CREATE FUNCTION app_private.require_rights_correction()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE owned app_private.customers; request_row app_private.customer_rights_requests;
BEGIN
  SELECT * INTO owned FROM app_private.customers WHERE id=NEW.customer_id;
  SELECT * INTO request_row FROM app_private.customer_rights_requests WHERE id=NEW.request_id;
  IF owned.id IS NULL OR request_row.id IS NULL OR owned.version<>NEW.profile_version OR owned.updated_at<>NEW.created_at
    OR encode(sha256(convert_to(app_private.rights_profile_projection(owned)::text,'UTF8')),'hex')<>NEW.profile_digest
    OR request_row.customer_id<>NEW.customer_id OR request_row.request_type<>'correction' OR request_row.status<>'completed'
    OR request_row.version<>NEW.resulting_version OR request_row.updated_at<>NEW.created_at
    OR request_row.review_reference IS DISTINCT FROM NEW.review_reference OR request_row.decision_notice IS DISTINCT FROM NEW.decision_notice THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Actual correction and retained receipt must commit together'; END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER rights_correction_commit AFTER INSERT ON app_private.customer_rights_corrections DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.require_rights_correction();
ALTER FUNCTION app_private.rights_read(text,uuid,uuid,jsonb) RENAME TO rights_read_triage_core;
ALTER FUNCTION app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO rights_change_triage_core;
REVOKE ALL ON FUNCTION app_private.rights_read_triage_core(text,uuid,uuid,jsonb),app_private.rights_change_triage_core(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE FUNCTION app_private.rights_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb; target app_private.customer_rights_requests; owned app_private.customers; correction app_private.customer_rights_corrections;
BEGIN
  reply:=app_private.rights_read_triage_core(p_handle,p_actor,p_session,p_command);
  IF reply->>'state'='record' THEN
    SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=(p_command->>'id')::uuid;
    -- Core acquired the same customer advisory and exact request lock first; no provider work under locks.
    IF target.request_type='correction' AND target.status='reviewing' THEN
      SELECT * INTO owned FROM app_private.customers WHERE id=target.customer_id FOR UPDATE;
    END IF;
    SELECT * INTO correction FROM app_private.customer_rights_corrections WHERE request_id=target.id;
    reply:=reply||jsonb_build_object('correctionProfile',CASE WHEN owned.id IS NOT NULL THEN app_private.rights_profile_projection(owned) ELSE NULL END,
      'correction',CASE WHEN correction.id IS NOT NULL THEN app_private.rights_correction_projection(correction) ELSE NULL END);
  END IF;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN reply;
END;
$function$;
CREATE FUNCTION app_private.rights_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.customer_rights_requests; owned app_private.customers; changed app_private.customers;
  correction app_private.customer_rights_corrections; target_customer uuid; own_id uuid; expected bigint; profile_expected bigint;
  reference_value text; notice text; corrected_name text; company text; observed timestamptz; verified timestamptz; command_digest text;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'correct' THEN RETURN app_private.rights_change_triage_core(p_handle,p_actor,p_session,p_command,p_challenge,p_factor); END IF;
  own_session:=app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>12000
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>8 OR NOT(p_command ?& ARRAY['kind','id','version','profileVersion','reviewReference','notice','fullName','companyName'])
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number'
    OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$' OR jsonb_typeof(p_command->'profileVersion') IS DISTINCT FROM 'number'
    OR p_command->>'profileVersion' !~ '^[1-9][0-9]{0,14}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed correction required'; END IF;
  own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint; profile_expected:=(p_command->>'profileVersion')::bigint;
  IF expected>=999999999999999 OR profile_expected>=999999999999999 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Safe correction versions required'; END IF;
  reference_value:=p_command->>'reviewReference'; notice:=p_command->>'notice'; corrected_name:=p_command->>'fullName'; company:=p_command->>'companyName';
  IF jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string' OR length(btrim(reference_value)) NOT BETWEEN 1 AND 200
    OR reference_value<>btrim(reference_value) OR reference_value ~ '[[:cntrl:]]'
    OR jsonb_typeof(p_command->'notice') IS DISTINCT FROM 'string' OR length(btrim(notice)) NOT BETWEEN 10 AND 2000 OR notice<>btrim(notice) OR notice ~ '[[:cntrl:]]'
    OR jsonb_typeof(p_command->'fullName') IS DISTINCT FROM 'string' OR length(btrim(corrected_name)) NOT BETWEEN 1 AND 120 OR corrected_name<>btrim(corrected_name) OR corrected_name ~ '[[:cntrl:]]'
    OR jsonb_typeof(p_command->'companyName') NOT IN('null','string') OR company IS NOT NULL AND (length(company)>160 OR company<>btrim(company) OR company ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded actual corrected display fields required'; END IF;
  SELECT customer_id INTO target_customer FROM app_private.customer_rights_requests WHERE id=own_id;
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights request unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=own_id FOR UPDATE;
  SELECT * INTO owned FROM app_private.customers WHERE id=target_customer FOR UPDATE;
  IF target.request_type<>'correction' OR target.status<>'reviewing' OR target.version<>expected OR target.review_reference IS NULL OR target.review_due_at IS NULL
    OR owned.id IS NULL OR owned.version<>profile_expected THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current reviewed request/profile required'; END IF;
  IF owned.account_type<>'client' AND company IS NOT NULL OR (owned.full_name=corrected_name AND owned.company_name IS NOT DISTINCT FROM company)
    OR reference_value=target.review_reference OR EXISTS(SELECT 1 FROM app_private.customer_rights_events WHERE request_id=own_id AND review_reference=reference_value)
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_corrections WHERE request_id=own_id) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Distinct actual reviewed correction required'; END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor AND verified_at IS NOT NULL
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own correction verification required'; END IF;
  command_digest:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'rights.correct',own_id::text,verified,verified+interval '5 minutes',command_digest);
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' OR NOT isfinite(owned.updated_at) OR observed<owned.updated_at OR observed<target.updated_at THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Correction verification/profile clock unavailable'; END IF;
  UPDATE app_private.customers SET full_name=corrected_name,company_name=company,version=version+1,updated_at=observed WHERE id=target_customer RETURNING * INTO changed;
  INSERT INTO app_private.customer_rights_corrections(request_id,customer_id,actor_id,challenge_id,command_digest,previous_version,resulting_version,
    previous_profile_version,profile_version,previous_profile_digest,profile_digest,review_reference,decision_notice,created_at)
    VALUES(own_id,target_customer,p_actor,p_challenge,command_digest,target.version,target.version+1,owned.version,changed.version,
      encode(sha256(convert_to(app_private.rights_profile_projection(owned)::text,'UTF8')),'hex'),
      encode(sha256(convert_to(app_private.rights_profile_projection(changed)::text,'UTF8')),'hex'),reference_value,notice,observed) RETURNING * INTO correction;
  UPDATE app_private.customer_rights_requests SET version=version+1,updated_at=observed,status='completed',review_reference=reference_value,decision_notice=notice
    WHERE id=own_id RETURNING * INTO target;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'rights.correct',own_id,'committed',jsonb_build_object('version',target.version,'profileVersion',changed.version));
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','corrected','operation','correct','record',app_private.rights_summary(target),
    'profile',app_private.rights_profile_projection(changed),'correction',app_private.rights_correction_projection(correction));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.guard_rights_request(),app_private.require_rights_event(),app_private.rights_profile_projection(app_private.customers),
  app_private.rights_correction_projection(app_private.customer_rights_corrections),app_private.require_rights_correction(),
  app_private.rights_read(text,uuid,uuid,jsonb),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
