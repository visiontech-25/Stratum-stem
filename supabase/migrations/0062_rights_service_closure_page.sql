-- After0061. Owned closure disclosure through the existing reviewed rights page/release workflow.
-- SOURCE ONLY, NOT RUN. No new table, role, runtime callable, erasure or external fulfillment.
-- The singleton omits Auth identity, command digest and private staff evidence; empty means no recorded closure at capture.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.customer_rights_disclosures DROP CONSTRAINT customer_rights_disclosures_scope_check;
ALTER TABLE app_private.customer_rights_disclosures ADD CONSTRAINT customer_rights_disclosures_scope_check
  CHECK(scope IN('profile','contacts','consent','acceptance','support','support_events','rights','payments','service_closure'));
ALTER TABLE app_private.customer_rights_disclosures ADD CONSTRAINT rights_service_closure_page_shape
  CHECK(scope<>'service_closure' OR after_id IS NULL AND next_id IS NULL AND row_count<=1);

ALTER FUNCTION app_private.rights_data_page(app_private.customer_rights_requests,text,uuid) RENAME TO rights_data_page_before_service_closure;
CREATE FUNCTION app_private.rights_data_page(p_request app_private.customer_rights_requests,p_scope text,p_after uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE closure app_private.customer_service_closures;
BEGIN
  IF p_scope IS DISTINCT FROM 'service_closure' THEN
    RETURN app_private.rights_data_page_before_service_closure(p_request,p_scope,p_after); END IF;
  IF p_after IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Closure scope has no cursor'; END IF;
  IF p_request.id IS NULL OR NOT EXISTS(SELECT 1 FROM app_private.customer_rights_requests
    WHERE id=p_request.id AND customer_id=p_request.customer_id AND version=p_request.version
      AND status='reviewing' AND request_type IN('access','export')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current native reviewed request required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||p_request.customer_id::text,0));
  SELECT * INTO closure FROM app_private.customer_service_closures WHERE user_id=p_request.customer_id;
  RETURN jsonb_build_object('scope',p_scope,'entries',CASE WHEN closure.user_id IS NULL THEN '[]'::jsonb
    ELSE jsonb_build_array(jsonb_build_object('kind','service_closure','id',closure.request_id,
      'recordedAt',closure.closed_at,'rightsRequestId',closure.rights_request_id,'profileVersion',closure.profile_version)) END,'next',NULL);
END;
$function$;

-- Keep the existing current-cofounder/fresh-factor/customer lock/version/proof/audit/capture consumer unchanged
-- except for this one finite scope. All outer retention, redaction and account-release wrappers stay in place.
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
    OR jsonb_typeof(p_command->'scope') IS DISTINCT FROM 'string' OR p_command->>'scope' NOT IN('profile','contacts','consent','acceptance','support','support_events','rights','payments','service_closure')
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

REVOKE ALL ON FUNCTION app_private.rights_data_page_before_service_closure(app_private.customer_rights_requests,text,uuid),
  app_private.rights_data_page(app_private.customer_rights_requests,text,uuid),
  app_private.rights_change_data_core(text,uuid,uuid,jsonb,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;

