-- Same-customer contact/payment disclosure pages after0055. Authored only; NOT RUN, 2026-11-12.
-- Reuses existing rights proofs, captured pages and account-only release. No new table, role or runtime grant.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Extend the original scope check without rewriting any retained disclosure or release.
ALTER TABLE app_private.customer_rights_disclosures DROP CONSTRAINT customer_rights_disclosures_scope_check;
ALTER TABLE app_private.customer_rights_disclosures ADD CONSTRAINT customer_rights_disclosures_scope_check
  CHECK(scope IN('profile','contacts','consent','acceptance','support','support_events','rights','payments'));
ALTER TABLE app_private.customer_rights_disclosures ADD CONSTRAINT rights_contact_page_shape
  CHECK(scope<>'contacts' OR after_id IS NULL AND next_id IS NULL AND row_count=1);
CREATE INDEX rights_payments_owned_keyset ON app_private.payments(customer_id,created_at DESC,id DESC);

-- The locked request supplies ownership. Contacts are current stored values, not fresh Auth verification
-- or a permitted delivery destination. Payment rows reuse the existing customer-safe agreement projection;
-- private codes, provider transaction IDs, payer/contact evidence and staff review details stay excluded.
CREATE OR REPLACE FUNCTION app_private.rights_data_page(p_request app_private.customer_rights_requests,p_scope text,p_after uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE owned app_private.customers; cursor_time timestamptz; rows_json jsonb; next_id uuid; more boolean;
BEGIN
  IF p_request.id IS NULL OR p_scope IS NULL OR p_scope NOT IN('profile','contacts','consent','acceptance','support','support_events','rights','payments') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed same-customer scope required'; END IF;
  IF p_scope IN('contacts','payments') AND NOT EXISTS(SELECT 1 FROM app_private.customer_rights_requests
    WHERE id=p_request.id AND customer_id=p_request.customer_id AND version=p_request.version
      AND status='reviewing' AND request_type IN('access','export')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current native reviewed request required'; END IF;
  IF p_scope IN('profile','contacts') THEN
    IF p_after IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Singleton scope has no cursor'; END IF;
    SELECT * INTO owned FROM app_private.customers WHERE id=p_request.customer_id FOR UPDATE;
    IF owned.id IS NULL OR NOT isfinite(owned.updated_at) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current account unavailable'; END IF;
    IF p_scope='contacts' THEN
      RETURN jsonb_build_object('scope',p_scope,'entries',jsonb_build_array(jsonb_build_object('kind','contacts','id',p_request.id,
        'recordedAt',owned.updated_at,'version',owned.version,'email',owned.email,'phone',owned.phone)),'next',NULL);
    END IF;
    RETURN jsonb_build_object('scope',p_scope,'entries',jsonb_build_array(jsonb_build_object('kind','profile','id',p_request.id,'recordedAt',owned.updated_at,
      'version',owned.version,'accountType',owned.account_type,'fullName',owned.full_name,'companyName',owned.company_name)),'next',NULL);
  END IF;
  IF p_scope='payments' AND (SELECT count(*) FROM (SELECT id FROM app_private.payments
    WHERE customer_id=p_request.customer_id LIMIT 10001) bounded)>10000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Owned payment disclosure exceeds bounded work'; END IF;
  IF p_after IS NOT NULL THEN
    CASE p_scope
      WHEN 'consent' THEN SELECT recorded_at INTO cursor_time FROM app_private.consent_events WHERE id=p_after AND user_id=p_request.customer_id;
      WHEN 'acceptance' THEN SELECT a.accepted_at INTO cursor_time FROM app_private.legal_acceptances a JOIN app_private.legal_documents d ON d.id=a.document_id
        WHERE a.document_id=p_after AND a.user_id=p_request.customer_id AND d.audience='customer' AND d.kind IN('terms','privacy');
      WHEN 'support' THEN SELECT created_at INTO cursor_time FROM app_private.support_reports WHERE id=p_after AND customer_id=p_request.customer_id;
      WHEN 'support_events' THEN SELECT e.created_at INTO cursor_time FROM app_private.support_events e JOIN app_private.support_reports r ON r.id=e.report_id
        WHERE e.id=p_after AND r.customer_id=p_request.customer_id;
      WHEN 'rights' THEN SELECT created_at INTO cursor_time FROM app_private.customer_rights_requests WHERE id=p_after AND customer_id=p_request.customer_id;
      WHEN 'payments' THEN SELECT created_at INTO cursor_time FROM app_private.payments WHERE id=p_after AND customer_id=p_request.customer_id;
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
    UNION ALL
    SELECT id,created_at,NULL::jsonb FROM app_private.payments WHERE p_scope='payments' AND customer_id=p_request.customer_id
  ), candidates AS (SELECT * FROM owned_rows WHERE p_after IS NULL OR (at,id)<(cursor_time,p_after) ORDER BY at DESC,id DESC LIMIT 31),
    visible AS (SELECT * FROM candidates ORDER BY at DESC,id DESC LIMIT 30)
  SELECT COALESCE((SELECT jsonb_agg(CASE WHEN p_scope='payments' THEN jsonb_build_object('kind','payments','id',id,'recordedAt',at,
      'record',app_private.payment_owned_projection(id)) ELSE data END ORDER BY at DESC,id DESC) FROM visible),'[]'::jsonb),
    (SELECT count(*)>30 FROM candidates),(SELECT id FROM visible ORDER BY at,id LIMIT 1) INTO rows_json,more,next_id;
  RETURN jsonb_build_object('scope',p_scope,'entries',rows_json,'next',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;

-- This is the existing data-page core renamed by0031. Preserve its exact proof, replay, version,
-- distinct-review, bounded-page and audit contract; outer retention/redaction/release wrappers stay in place.
CREATE OR REPLACE FUNCTION app_private.rights_change_data_core(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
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
    OR jsonb_typeof(p_command->'scope') IS DISTINCT FROM 'string' OR p_command->>'scope' NOT IN('profile','contacts','consent','acceptance','support','support_events','rights','payments')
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
REVOKE ALL ON FUNCTION app_private.rights_data_page(app_private.customer_rights_requests,text,uuid),
  app_private.rights_change_data_core(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
