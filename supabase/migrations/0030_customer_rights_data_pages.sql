-- After0029/grants0046. Controlled same-customer data pages, not fulfillment. NOT RUN, 2026-11-10.
-- No recipient/download/provider/identity-selection command; evidence retains digests, not raw page snapshots.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.customer_rights_disclosures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES app_private.customer_rights_requests(id) ON DELETE RESTRICT,
  request_version bigint NOT NULL CHECK(request_version BETWEEN 1 AND 999999999999999),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command_digest text NOT NULL CHECK(command_digest ~ '^[a-f0-9]{64}$'),
  scope text NOT NULL CHECK(scope IN('profile','consent','acceptance','support','support_events','rights')),
  after_id uuid, next_id uuid,
  row_count integer NOT NULL CHECK(row_count BETWEEN 0 AND 30),
  page_digest text NOT NULL CHECK(page_digest ~ '^[a-f0-9]{64}$'),
  review_reference text NOT NULL CHECK(length(btrim(review_reference)) BETWEEN 1 AND 200 AND review_reference=btrim(review_reference) AND review_reference !~ '[[:cntrl:]]'),
  created_at timestamptz NOT NULL CHECK(isfinite(created_at)),
  UNIQUE(request_id,review_reference),
  CHECK(next_id IS NULL OR row_count=30),
  CHECK(scope<>'profile' OR after_id IS NULL AND next_id IS NULL AND row_count=1)
);
CREATE INDEX rights_disclosure_history ON app_private.customer_rights_disclosures(request_id,created_at DESC,id DESC);
ALTER TABLE app_private.customer_rights_disclosures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_rights_disclosures FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE TRIGGER rights_disclosures_immutable BEFORE UPDATE OR DELETE ON app_private.customer_rights_disclosures FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER rights_disclosures_no_truncate BEFORE TRUNCATE ON app_private.customer_rights_disclosures FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('rights.export_page','security','member','cofounder',true);
CREATE FUNCTION app_private.rights_disclosure_projection(p_row app_private.customer_rights_disclosures)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_row.id,'requestVersion',p_row.request_version,'scope',p_row.scope,'after',p_row.after_id,'next',p_row.next_id,
    'rowCount',p_row.row_count,'pageDigest',p_row.page_digest,'reviewReference',p_row.review_reference,'createdAt',p_row.created_at);
$function$;
-- All rows are selected by the already locked native request's customer, never a browser customer UUID.
-- Single-scope keyset pages; the cursor coordinate is recovered from the same owned/scope row.
CREATE FUNCTION app_private.rights_data_page(p_request app_private.customer_rights_requests,p_scope text,p_after uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE owned app_private.customers; cursor_time timestamptz; rows_json jsonb; next_id uuid; more boolean;
BEGIN
  IF p_request.id IS NULL OR p_scope IS NULL OR p_scope NOT IN('profile','consent','acceptance','support','support_events','rights') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed same-customer scope required'; END IF;
  IF p_scope='profile' THEN
    IF p_after IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Profile has no cursor'; END IF;
    SELECT * INTO owned FROM app_private.customers WHERE id=p_request.customer_id FOR UPDATE;
    IF owned.id IS NULL OR NOT isfinite(owned.updated_at) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current profile unavailable'; END IF;
    RETURN jsonb_build_object('scope',p_scope,'entries',jsonb_build_array(jsonb_build_object('kind','profile','id',p_request.id,'recordedAt',owned.updated_at,
      'version',owned.version,'accountType',owned.account_type,'fullName',owned.full_name,'companyName',owned.company_name)),'next',NULL);
  END IF;
  IF p_after IS NOT NULL THEN
    CASE p_scope
      WHEN 'consent' THEN SELECT recorded_at INTO cursor_time FROM app_private.consent_events WHERE id=p_after AND user_id=p_request.customer_id;
      WHEN 'acceptance' THEN SELECT a.accepted_at INTO cursor_time FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
        WHERE a.document_id=p_after AND a.user_id=p_request.customer_id AND d.audience='customer' AND d.kind IN('terms','privacy');
      WHEN 'support' THEN SELECT created_at INTO cursor_time FROM app_private.support_reports WHERE id=p_after AND customer_id=p_request.customer_id;
      WHEN 'support_events' THEN SELECT e.created_at INTO cursor_time FROM app_private.support_events e JOIN app_private.support_reports r ON r.id=e.report_id
        WHERE e.id=p_after AND r.customer_id=p_request.customer_id;
      WHEN 'rights' THEN SELECT created_at INTO cursor_time FROM app_private.customer_rights_requests WHERE id=p_after AND customer_id=p_request.customer_id;
    END CASE;
    IF cursor_time IS NULL OR NOT isfinite(cursor_time) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-customer same-scope cursor required'; END IF;
  END IF;
  WITH owned_rows AS (
    SELECT id,recorded_at AS at,jsonb_build_object('kind','consent','id',id,'recordedAt',recorded_at,'purpose',purpose,'granted',granted,'noticeVersion',notice_version) AS data
      FROM app_private.consent_events WHERE p_scope='consent' AND user_id=p_request.customer_id
    UNION ALL
    SELECT a.document_id,a.accepted_at,jsonb_build_object('kind','acceptance','id',a.document_id,'recordedAt',a.accepted_at,'acceptanceKind',a.acceptance_kind,
      'documentKind',d.kind,'documentVersion',d.version,'title',d.title,'digest',d.content_digest)
      FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
      WHERE p_scope='acceptance' AND a.user_id=p_request.customer_id AND d.audience='customer' AND d.kind IN('terms','privacy')
    UNION ALL
    SELECT id,created_at,jsonb_build_object('kind','support','id',id,'recordedAt',created_at,'category',category,'message',message,'status',status,'version',version)
      FROM app_private.support_reports WHERE p_scope='support' AND customer_id=p_request.customer_id
    UNION ALL
    SELECT e.id,e.created_at,jsonb_build_object('kind','support_events','id',e.id,'recordedAt',e.created_at,'reportId',e.report_id,'eventKind',e.kind,
      'text',e.text,'version',e.resulting_version,'status',e.status)
      FROM app_private.support_events e JOIN app_private.support_reports r ON r.id=e.report_id WHERE p_scope='support_events' AND r.customer_id=p_request.customer_id
    UNION ALL
    SELECT id,created_at,jsonb_build_object('kind','rights','id',id,'recordedAt',created_at,'requestType',request_type,'message',message,'status',status,
      'version',version,'updatedAt',updated_at,'decisionNotice',decision_notice)
      FROM app_private.customer_rights_requests WHERE p_scope='rights' AND customer_id=p_request.customer_id
  ), candidates AS (SELECT * FROM owned_rows WHERE p_after IS NULL OR (at,id)<(cursor_time,p_after) ORDER BY at DESC,id DESC LIMIT 31),
    visible AS (SELECT * FROM candidates ORDER BY at DESC,id DESC LIMIT 30)
  SELECT COALESCE((SELECT jsonb_agg(data ORDER BY at DESC,id DESC) FROM visible),'[]'::jsonb),(SELECT count(*)>30 FROM candidates),
    (SELECT id FROM visible ORDER BY at,id LIMIT 1) INTO rows_json,more,next_id;
  RETURN jsonb_build_object('scope',p_scope,'entries',rows_json,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
ALTER FUNCTION app_private.rights_read(text,uuid,uuid,jsonb) RENAME TO rights_read_correction_core;
ALTER FUNCTION app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO rights_change_correction_core;
REVOKE ALL ON FUNCTION app_private.rights_read_correction_core(text,uuid,uuid,jsonb),app_private.rights_change_correction_core(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE FUNCTION app_private.rights_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE current_record jsonb; own_id uuid; cursor_id uuid; cursor_time timestamptz; entries jsonb; more boolean; next_id uuid;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'disclosures' THEN RETURN app_private.rights_read_correction_core(p_handle,p_actor,p_session,p_command); END IF;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>512 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>3
    OR NOT(p_command ?& ARRAY['kind','id','after']) OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'after') NOT IN('null','string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact disclosure history required'; END IF;
  own_id:=(p_command->>'id')::uuid; cursor_id:=(p_command->>'after')::uuid;
  current_record:=app_private.rights_read_correction_core(p_handle,p_actor,p_session,jsonb_build_object('kind','record','id',own_id,'after',NULL));
  IF cursor_id IS NOT NULL THEN
    SELECT created_at INTO cursor_time FROM app_private.customer_rights_disclosures WHERE id=cursor_id AND request_id=own_id;
    IF cursor_time IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-request disclosure cursor required'; END IF;
  END IF;
  WITH candidates AS (SELECT d FROM app_private.customer_rights_disclosures d WHERE request_id=own_id
    AND (cursor_id IS NULL OR (created_at,id)<(cursor_time,cursor_id)) ORDER BY created_at DESC,id DESC LIMIT 31),
    visible AS (SELECT d FROM candidates ORDER BY (d).created_at DESC,(d).id DESC LIMIT 30)
  SELECT COALESCE((SELECT jsonb_agg(app_private.rights_disclosure_projection(d) ORDER BY (d).created_at DESC,(d).id DESC) FROM visible),'[]'::jsonb),
    (SELECT count(*)>30 FROM candidates),(SELECT (d).id FROM visible ORDER BY (d).created_at,(d).id LIMIT 1) INTO entries,more,next_id;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','disclosures','id',own_id,'version',current_record->'version','entries',entries,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
CREATE FUNCTION app_private.rights_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.customer_rights_requests; own_id uuid; target_customer uuid; expected bigint;
  scope_value text; cursor_id uuid; reference_value text; observed timestamptz; verified timestamptz; digest_value text; page jsonb;
  disclosure app_private.customer_rights_disclosures;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'export_page' THEN RETURN app_private.rights_change_correction_core(p_handle,p_actor,p_session,p_command,p_challenge,p_factor); END IF;
  own_session:=app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>2048 OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>6
    OR NOT(p_command ?& ARRAY['kind','id','version','scope','after','reviewReference']) OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR p_command->>'version' !~ '^[1-9][0-9]{0,14}$'
    OR jsonb_typeof(p_command->'scope') IS DISTINCT FROM 'string' OR p_command->>'scope' NOT IN('profile','consent','acceptance','support','support_events','rights')
    OR jsonb_typeof(p_command->'after') NOT IN('null','string') OR jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string'
    OR length(btrim(p_command->>'reviewReference')) NOT BETWEEN 1 AND 200 OR p_command->>'reviewReference'<>btrim(p_command->>'reviewReference')
    OR p_command->>'reviewReference' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact reviewed data-page command required'; END IF;
  own_id:=(p_command->>'id')::uuid; expected:=(p_command->>'version')::bigint; scope_value:=p_command->>'scope';
  cursor_id:=(p_command->>'after')::uuid; reference_value:=p_command->>'reviewReference';
  SELECT customer_id INTO target_customer FROM app_private.customer_rights_requests WHERE id=own_id;
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights request unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=own_id FOR UPDATE;
  IF target.version<>expected OR target.request_type NOT IN('access','export') OR target.status<>'reviewing' OR target.review_reference IS NULL OR target.review_due_at IS NULL
    OR reference_value=target.review_reference OR EXISTS(SELECT 1 FROM app_private.customer_rights_events WHERE request_id=own_id AND review_reference=reference_value)
    OR EXISTS(SELECT 1 FROM app_private.customer_rights_disclosures WHERE request_id=own_id AND review_reference=reference_value) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Current reviewed access/export and distinct evidence required'; END IF;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor AND verified_at IS NOT NULL
    AND isfinite(verified_at) AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own page verification required'; END IF;
  digest_value:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'rights.export_page',own_id::text,verified,verified+interval '5 minutes',digest_value);
  page:=app_private.rights_data_page(target,scope_value,cursor_id);
  IF octet_length(page::text)>524288 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Bounded data-page transfer required'; END IF;
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session); observed:=clock_timestamp();
  IF verified<=observed-interval '60 seconds' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Data-page verification expired'; END IF;
  INSERT INTO app_private.customer_rights_disclosures(request_id,request_version,actor_id,challenge_id,command_digest,scope,after_id,next_id,row_count,page_digest,review_reference,created_at)
    VALUES(own_id,target.version,p_actor,p_challenge,digest_value,scope_value,cursor_id,(page->>'next')::uuid,jsonb_array_length(page->'entries'),
      encode(sha256(convert_to(page::text,'UTF8')),'hex'),reference_value,observed) RETURNING * INTO disclosure;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'rights.export_page',own_id,'committed',jsonb_build_object('version',target.version,'scope',scope_value,'rowCount',disclosure.row_count));
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','exported','operation','export_page','record',app_private.rights_summary(target),'page',page,
    'disclosure',app_private.rights_disclosure_projection(disclosure));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.rights_disclosure_projection(app_private.customer_rights_disclosures),
  app_private.rights_data_page(app_private.customer_rights_requests,text,uuid),app_private.rights_read(text,uuid,uuid,jsonb),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
