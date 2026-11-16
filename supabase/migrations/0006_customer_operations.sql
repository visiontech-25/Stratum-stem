-- Fixed owned customer operations. Authored 2026-11-08, NOT applied or verified.
-- After migrations 0001..0005; runtime grants are a separate operator step.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
DROP INDEX app_private.customer_consent_latest; -- consent_latest already has the same key order.

CREATE FUNCTION app_private.customer_current_policy()
RETURNS app_private.customer_policies LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE policy app_private.customer_policies; observed timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT p.* INTO policy FROM app_private.customer_policies p
    JOIN app_private.legal_documents t ON t.id = p.terms_id
    JOIN app_private.legal_documents n ON n.id = p.privacy_id
    WHERE p.retired_at IS NULL AND p.effective_at <= observed AND pg_catalog.isfinite(p.effective_at)
      AND t.audience = 'customer' AND t.kind = 'terms' AND t.retired_at IS NULL
      AND n.audience = 'customer' AND n.kind = 'privacy' AND n.retired_at IS NULL
      AND pg_catalog.isfinite(t.effective_at) AND t.effective_at <= observed
      AND pg_catalog.isfinite(n.effective_at) AND n.effective_at <= observed
      AND length(p.approved_reference) > 0 AND length(t.approved_reference) > 0 AND length(n.approved_reference) > 0
    FOR SHARE OF p,t,n;
  RETURN policy;
END;
$function$;
CREATE FUNCTION app_private.customer_terms_current(p_user uuid,p_policy app_private.customer_policies)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $function$
  SELECT p_policy.version IS NOT NULL AND EXISTS (
    SELECT 1 FROM app_private.legal_acceptances a WHERE a.user_id = p_user
      AND a.document_id = p_policy.terms_id AND a.acceptance_kind = 'terms') AND EXISTS (
    SELECT 1 FROM app_private.legal_acceptances a WHERE a.user_id = p_user
      AND a.document_id = p_policy.privacy_id AND a.acceptance_kind = 'privacy_acknowledgement');
$function$;
CREATE FUNCTION app_private.customer_validate_payload(c app_private.customer_operation_contexts,p_payload text,p_fields text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE data jsonb; actual text[]; expected text[];
BEGIN
  IF p_payload IS NULL OR pg_catalog.octet_length(p_payload) > 16384 THEN RAISE EXCEPTION 'Invalid customer command'; END IF;
  data := p_payload::jsonb;
  IF pg_catalog.jsonb_typeof(data) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid customer command'; END IF;
  SELECT pg_catalog.array_agg(k ORDER BY k) INTO actual FROM pg_catalog.jsonb_object_keys(data) k;
  SELECT pg_catalog.array_agg(k ORDER BY k) INTO expected FROM pg_catalog.unnest(p_fields) k;
  IF actual IS DISTINCT FROM expected OR data->>'kind' IS DISTINCT FROM c.operation
    OR (c.operation <> 'read' AND (data->>'requestId')::uuid IS DISTINCT FROM c.request_id)
    OR (c.operation <> 'read' AND c.digest IS DISTINCT FROM pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(data::text,'UTF8')),'hex')) THEN
    RAISE EXCEPTION 'Customer command binding mismatch';
  END IF;
  RETURN data;
END;
$function$;
CREATE FUNCTION app_private.customer_require_acceptance(c app_private.customer_operation_contexts,data jsonb)
RETURNS app_private.customer_policies LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE policy app_private.customer_policies;
BEGIN
  policy := app_private.customer_current_policy();
  IF policy.version IS NULL OR data->>'policyVersion' IS DISTINCT FROM policy.version
    OR (data->>'termsId')::uuid IS DISTINCT FROM policy.terms_id
    OR (data->>'privacyId')::uuid IS DISTINCT FROM policy.privacy_id
    OR data->'acceptsTerms' IS DISTINCT FROM 'true'::jsonb OR data->'acknowledgesPrivacy' IS DISTINCT FROM 'true'::jsonb
    OR NOT EXISTS (SELECT 1 FROM app_private.legal_documents d WHERE d.id = policy.terms_id AND d.content_digest = data->>'termsDigest')
    OR NOT EXISTS (SELECT 1 FROM app_private.legal_documents d WHERE d.id = policy.privacy_id AND d.content_digest = data->>'privacyDigest') THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Current approved documents required';
  END IF;
  RETURN policy;
END;
$function$;
CREATE FUNCTION app_private.customer_record_acceptance(c app_private.customer_operation_contexts,policy app_private.customer_policies)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
BEGIN
  INSERT INTO app_private.legal_acceptances(user_id,document_id,acceptance_kind)
    VALUES(c.user_id,policy.terms_id,'terms'),(c.user_id,policy.privacy_id,'privacy_acknowledgement') ON CONFLICT DO NOTHING;
END;
$function$;
CREATE FUNCTION app_private.customer_require_owned(c app_private.customer_operation_contexts,p_current_terms boolean)
RETURNS app_private.customers LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE owned app_private.customers; policy app_private.customer_policies;
BEGIN
  SELECT * INTO owned FROM app_private.customers WHERE id = c.user_id FOR UPDATE;
  IF owned.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Owned customer required'; END IF;
  IF p_current_terms THEN
    policy := app_private.customer_current_policy();
    IF NOT app_private.customer_terms_current(c.user_id,policy) THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Current terms required';
    END IF;
  END IF;
  RETURN owned;
END;
$function$;

CREATE FUNCTION app_private.customer_read(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; policy app_private.customer_policies; owned app_private.customers;
  policy_json jsonb := NULL; customer_json jsonb := NULL; consents jsonb; reports jsonb; rights jsonb; reply jsonb;
BEGIN
  c := app_private.consume_customer_operation('read');
  PERFORM app_private.customer_validate_payload(c,p_payload,ARRAY['kind']);
  policy := app_private.customer_current_policy();
  IF policy.version IS NOT NULL THEN
    SELECT pg_catalog.jsonb_build_object('version',policy.version,'notice',policy.notice,'consentNoticeVersion',policy.consent_notice_version,
      'terms',pg_catalog.jsonb_build_object('id',t.id,'version',t.version,'title',t.title,'body',t.body,'digest',t.content_digest,'effectiveAt',t.effective_at),
      'privacy',pg_catalog.jsonb_build_object('id',n.id,'version',n.version,'title',n.title,'body',n.body,'digest',n.content_digest,'effectiveAt',n.effective_at))
      INTO policy_json FROM app_private.legal_documents t,app_private.legal_documents n WHERE t.id = policy.terms_id AND n.id = policy.privacy_id;
  END IF;
  SELECT * INTO owned FROM app_private.customers WHERE id = c.user_id;
  IF owned.id IS NOT NULL THEN
    customer_json := pg_catalog.jsonb_build_object('fullName',owned.full_name,'accountType',owned.account_type,'companyName',owned.company_name,
      'version',owned.version,'email',c.verified_email,'termsCurrent',app_private.customer_terms_current(c.user_id,policy));
  END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('purpose',e.purpose,'granted',e.granted,'noticeVersion',e.notice_version)),'[]'::jsonb)
    INTO consents FROM (SELECT DISTINCT ON (purpose) purpose,granted,notice_version FROM app_private.consent_events
      WHERE user_id = c.user_id ORDER BY purpose,recorded_at DESC,id DESC) e;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',r.id,'category',r.category,'status',r.status,'createdAt',r.created_at)),'[]'::jsonb)
    INTO reports FROM (SELECT id,category,status,created_at FROM app_private.support_reports WHERE customer_id = c.user_id ORDER BY created_at DESC,id DESC LIMIT 30) r;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',r.id,'requestType',r.request_type,'status',r.status,'createdAt',r.created_at)),'[]'::jsonb)
    INTO rights FROM (SELECT id,request_type,status,created_at FROM app_private.customer_rights_requests WHERE customer_id = c.user_id ORDER BY created_at DESC,id DESC LIMIT 30) r;
  reply := pg_catalog.jsonb_build_object('state','account','customer',customer_json,'policy',policy_json,'consents',consents,'reports',reports,'rights',rights);
  PERFORM app_private.require_live_customer(c.user_id,c.session_id,c.verified_email,c.expires_at);
  RETURN reply;
END;
$function$;

CREATE FUNCTION app_private.customer_onboard(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; data jsonb; policy app_private.customer_policies; observed timestamptz;
BEGIN
  c := app_private.consume_customer_operation('onboard');
  data := app_private.customer_validate_payload(c,p_payload,ARRAY['kind','requestId','fullName','accountType','companyName','termsId','termsDigest',
    'privacyId','privacyDigest','policyVersion','acceptsTerms','acknowledgesPrivacy','declaresAdult','marketing','analytics']);
  IF NOT app_private.customer_claim_request(c) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  policy := app_private.customer_require_acceptance(c,data);
  observed := pg_catalog.clock_timestamp();
  IF data->'declaresAdult' IS DISTINCT FROM 'true'::jsonb OR NOT EXISTS (
    SELECT 1 FROM app_private.customer_eligibility e WHERE e.user_id = c.user_id AND e.policy_version = policy.version
      AND e.basis = policy.eligibility_mode AND e.verified_at <= observed AND e.expires_at > observed AND e.revoked_at IS NULL
    FOR SHARE) THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Reviewed eligibility required'; END IF;
  IF pg_catalog.jsonb_typeof(data->'fullName') IS DISTINCT FROM 'string' OR length(data->>'fullName') NOT BETWEEN 1 AND 120
    OR data->>'fullName' <> btrim(data->>'fullName') OR data->>'fullName' ~ '[[:cntrl:]]'
    OR data->>'accountType' NOT IN ('parent','student','client')
    OR pg_catalog.jsonb_typeof(data->'companyName') NOT IN ('string','null')
    OR (data->>'companyName' IS NOT NULL AND (data->>'accountType' <> 'client' OR length(data->>'companyName') > 160 OR data->>'companyName' ~ '[[:cntrl:]]'))
    OR pg_catalog.jsonb_typeof(data->'marketing') IS DISTINCT FROM 'boolean' OR pg_catalog.jsonb_typeof(data->'analytics') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'Invalid customer details';
  END IF;
  INSERT INTO app_private.customers(id,email,full_name,account_type,company_name,is_test)
    VALUES(c.user_id,c.verified_email,data->>'fullName',data->>'accountType',data->>'companyName',false);
  PERFORM app_private.customer_record_acceptance(c,policy);
  INSERT INTO app_private.consent_events(user_id,purpose,notice_version,granted) VALUES
    (c.user_id,'marketing',policy.consent_notice_version,(data->>'marketing')::boolean),
    (c.user_id,'analytics',policy.consent_notice_version,(data->>'analytics')::boolean);
  RETURN app_private.customer_finish_request(c);
END;
$function$;
CREATE FUNCTION app_private.customer_profile(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; data jsonb; owned app_private.customers;
BEGIN
  c := app_private.consume_customer_operation('profile');
  data := app_private.customer_validate_payload(c,p_payload,ARRAY['kind','requestId','expectedVersion','fullName','companyName']);
  IF NOT app_private.customer_claim_request(c) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  -- A necessary owned correction is not blocked by terms reacceptance.
  owned := app_private.customer_require_owned(c,false);
  IF pg_catalog.jsonb_typeof(data->'expectedVersion') IS DISTINCT FROM 'number' OR (data->>'expectedVersion')::bigint <> owned.version THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Profile version conflict';
  END IF;
  IF pg_catalog.jsonb_typeof(data->'fullName') IS DISTINCT FROM 'string' OR length(data->>'fullName') NOT BETWEEN 1 AND 120
    OR data->>'fullName' <> btrim(data->>'fullName') OR data->>'fullName' ~ '[[:cntrl:]]'
    OR pg_catalog.jsonb_typeof(data->'companyName') NOT IN ('string','null')
    OR (data->>'companyName' IS NOT NULL AND (owned.account_type <> 'client' OR length(data->>'companyName') > 160 OR data->>'companyName' ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'Invalid profile details';
  END IF;
  UPDATE app_private.customers SET full_name=data->>'fullName',company_name=data->>'companyName',version=version+1,updated_at=pg_catalog.clock_timestamp() WHERE id=c.user_id;
  RETURN app_private.customer_finish_request(c);
END;
$function$;
CREATE FUNCTION app_private.customer_accept_terms(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; data jsonb; policy app_private.customer_policies;
BEGIN
  c := app_private.consume_customer_operation('accept_terms');
  data := app_private.customer_validate_payload(c,p_payload,ARRAY['kind','requestId','termsId','termsDigest','privacyId','privacyDigest','policyVersion','acceptsTerms','acknowledgesPrivacy']);
  IF NOT app_private.customer_claim_request(c) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  PERFORM app_private.customer_require_owned(c,false);
  policy := app_private.customer_require_acceptance(c,data);
  PERFORM app_private.customer_record_acceptance(c,policy);
  RETURN app_private.customer_finish_request(c);
END;
$function$;
CREATE FUNCTION app_private.customer_consent(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; data jsonb; policy app_private.customer_policies; granted boolean;
BEGIN
  c := app_private.consume_customer_operation('consent');
  data := app_private.customer_validate_payload(c,p_payload,ARRAY['kind','requestId','purpose','noticeVersion','granted']);
  IF NOT app_private.customer_claim_request(c) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  PERFORM app_private.customer_require_owned(c,false);
  IF data->>'purpose' NOT IN ('marketing','analytics','child_photo','team_publication')
    OR pg_catalog.jsonb_typeof(data->'granted') IS DISTINCT FROM 'boolean'
    OR pg_catalog.jsonb_typeof(data->'noticeVersion') IS DISTINCT FROM 'string' OR length(data->>'noticeVersion') NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'Invalid consent'; END IF;
  granted := (data->>'granted')::boolean;
  IF granted THEN
    policy := app_private.customer_current_policy();
    -- Child/guardian evidence and staff team opt-in belong to distinct reviewed workflows.
    IF data->>'purpose' NOT IN ('marketing','analytics') OR policy.version IS NULL
      OR data->>'noticeVersion' IS DISTINCT FROM policy.consent_notice_version
      OR NOT app_private.customer_terms_current(c.user_id,policy) THEN RAISE EXCEPTION 'Consent authority unavailable'; END IF;
  ELSE
    -- Withdraw using an actually recorded notice even if the current policy is unavailable.
    IF NOT EXISTS (SELECT 1 FROM app_private.consent_events WHERE user_id=c.user_id AND purpose=data->>'purpose' AND notice_version=data->>'noticeVersion') THEN
      RAISE EXCEPTION 'Recorded consent notice required';
    END IF;
  END IF;
  INSERT INTO app_private.consent_events(user_id,purpose,notice_version,granted) VALUES(c.user_id,data->>'purpose',data->>'noticeVersion',granted);
  RETURN app_private.customer_finish_request(c);
END;
$function$;
CREATE FUNCTION app_private.customer_support(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; data jsonb;
BEGIN
  c := app_private.consume_customer_operation('support');
  data := app_private.customer_validate_payload(c,p_payload,ARRAY['kind','requestId','category','message']);
  IF NOT app_private.customer_claim_request(c) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  PERFORM app_private.customer_require_owned(c,false);
  IF data->>'category' NOT IN ('account','service','billing','privacy','other') OR pg_catalog.jsonb_typeof(data->'message') IS DISTINCT FROM 'string'
    OR length(data->>'message') NOT BETWEEN 10 AND 4000 OR data->>'message' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid support request'; END IF;
  INSERT INTO app_private.support_reports(customer_id,category,message) VALUES(c.user_id,data->>'category',data->>'message');
  RETURN app_private.customer_finish_request(c);
END;
$function$;
CREATE FUNCTION app_private.customer_rights(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; data jsonb;
BEGIN
  c := app_private.consume_customer_operation('rights');
  data := app_private.customer_validate_payload(c,p_payload,ARRAY['kind','requestId','requestType','message']);
  IF NOT app_private.customer_claim_request(c) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  PERFORM app_private.customer_require_owned(c,false);
  IF data->>'requestType' NOT IN ('access','correction','export','delete') OR pg_catalog.jsonb_typeof(data->'message') IS DISTINCT FROM 'string'
    OR length(data->>'message') NOT BETWEEN 10 AND 4000 OR data->>'message' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid rights request'; END IF;
  INSERT INTO app_private.customer_rights_requests(customer_id,request_type,message) VALUES(c.user_id,data->>'requestType',data->>'message');
  -- A durable request is neither export delivery nor deletion approval/completion.
  RETURN app_private.customer_finish_request(c);
END;
$function$;
CREATE FUNCTION app_private.customer_revoke_all(p_payload text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c app_private.customer_operation_contexts; reply jsonb; cutoff timestamptz;
BEGIN
  c := app_private.consume_customer_operation('revoke_all');
  PERFORM app_private.customer_validate_payload(c,p_payload,ARRAY['kind','requestId']);
  IF NOT app_private.customer_claim_request(c) THEN RETURN (SELECT result FROM app_private.customer_requests WHERE user_id=c.user_id AND request_id=c.request_id); END IF;
  -- Finish/live-check first; result and denial are still one indivisible transaction.
  reply := app_private.customer_finish_request(c);
  cutoff := pg_catalog.clock_timestamp();
  IF c.expires_at <= cutoff THEN RAISE EXCEPTION 'Customer identity expired'; END IF;
  INSERT INTO app_private.customer_identity_denials(user_id,issued_through,recorded_at) VALUES(c.user_id,cutoff,cutoff)
    ON CONFLICT(user_id) DO UPDATE SET issued_through=GREATEST(app_private.customer_identity_denials.issued_through,EXCLUDED.issued_through),
      generation=app_private.customer_identity_denials.generation+1,recorded_at=EXCLUDED.recorded_at;
  INSERT INTO app_private.customer_session_denials(user_id,session_id) VALUES(c.user_id,c.session_id) ON CONFLICT DO NOTHING;
  -- Live SQL checks compare original Auth session.created_at, never refreshed JWT iat.
  -- Provider cleanup is outside this transaction and is not implied by this result.
  RETURN reply;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.customer_current_policy(),app_private.customer_terms_current(uuid,app_private.customer_policies),
  app_private.customer_validate_payload(app_private.customer_operation_contexts,text,text[]),
  app_private.customer_require_acceptance(app_private.customer_operation_contexts,jsonb),
  app_private.customer_record_acceptance(app_private.customer_operation_contexts,app_private.customer_policies),
  app_private.customer_require_owned(app_private.customer_operation_contexts,boolean),app_private.customer_read(text),
  app_private.customer_onboard(text),app_private.customer_profile(text),app_private.customer_accept_terms(text),app_private.customer_consent(text),
  app_private.customer_support(text),app_private.customer_rights(text),app_private.customer_revoke_all(text)
  FROM PUBLIC,anon,authenticated,service_role,stratum_customer,stratum_admin;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
