-- After0052 and existing rights/customer grants. Authored only; NOT RUN, 2026-11-12.
-- Fixed account-only page release, not complete inventory/fulfillment, email or object storage.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.customer_rights_disclosures ADD COLUMN page_snapshot jsonb
  CHECK(page_snapshot IS NULL OR jsonb_typeof(page_snapshot)='object' AND octet_length(page_snapshot::text)<=524288);
-- Old digest-only disclosures cannot be reconstructed or released. New pages are captured
-- under the same customer lock as their private review; later profile/text changes are not substituted.
CREATE FUNCTION app_private.capture_rights_page()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.customer_rights_requests; proof app_private.staff_mfa_verifications; page jsonb;
BEGIN
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id;
  PERFORM app_private.require_rights_actor(proof.session_digest,NEW.actor_id,proof.auth_session_id);
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=NEW.request_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target.customer_id::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=NEW.request_id FOR UPDATE;
  IF target.id IS NULL OR target.status<>'reviewing' OR target.request_type NOT IN('access','export')
    OR target.version<>NEW.request_version OR proof.user_id IS DISTINCT FROM NEW.actor_id
    OR proof.operation IS DISTINCT FROM 'rights.export_page' OR proof.target_key IS DISTINCT FROM NEW.request_id::text
    OR proof.membership_command_digest IS DISTINCT FROM NEW.command_digest
    OR proof.verified_at<=NEW.created_at-interval '60 seconds' OR proof.verified_at>NEW.created_at OR proof.expires_at<=clock_timestamp()
    OR NEW.page_snapshot IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact native page capture required'; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM app_private.customer_rights_disclosures WHERE request_id=NEW.request_id LIMIT 100) bounded)>=100 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Reviewed page inventory bound reached'; END IF;
  page:=app_private.rights_data_page(target,NEW.scope,NEW.after_id);
  IF encode(sha256(convert_to(page::text,'UTF8')),'hex') IS DISTINCT FROM NEW.page_digest
    OR jsonb_array_length(page->'entries')<>NEW.row_count OR (page->>'next')::uuid IS DISTINCT FROM NEW.next_id THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Reviewed page changed before capture'; END IF;
  NEW.page_snapshot:=page;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rights_page_capture BEFORE INSERT ON app_private.customer_rights_disclosures FOR EACH ROW EXECUTE FUNCTION app_private.capture_rights_page();
INSERT INTO app_private.staff_operation_policies(operation,purpose,target_scope,access_kind,requires_step_up)
  VALUES('rights.release_page','security','member','cofounder',true);
CREATE TABLE app_private.customer_rights_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disclosure_id uuid NOT NULL UNIQUE REFERENCES app_private.customer_rights_disclosures(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL REFERENCES app_private.customer_rights_requests(id) ON DELETE RESTRICT,
  request_version bigint NOT NULL CHECK(request_version BETWEEN 1 AND 999999999999999),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL UNIQUE REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object' AND octet_length(command::text)<=8192),
  created_at timestamptz NOT NULL CHECK(isfinite(created_at))
);
CREATE INDEX rights_release_owned_pages ON app_private.customer_rights_releases(request_id,created_at DESC,id DESC);
ALTER TABLE app_private.customer_rights_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.customer_rights_releases FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE TRIGGER rights_releases_immutable BEFORE UPDATE OR DELETE ON app_private.customer_rights_releases FOR EACH ROW EXECUTE FUNCTION app_private.legal_history_guard();
CREATE TRIGGER rights_releases_no_truncate BEFORE TRUNCATE ON app_private.customer_rights_releases FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
-- Retained snapshots do not undo later lawful support redaction. Historical originals
-- remain private retention evidence; neither new releases nor owned reads may expose them.
CREATE FUNCTION app_private.rights_page_available(p_page jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT p_page IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_page->'entries') AS entries(item)
    JOIN app_private.support_reports r ON r.id=CASE WHEN item->>'kind'='support' THEN (item->>'id')::uuid
      WHEN item->>'kind'='support_events' THEN (item->>'reportId')::uuid ELSE NULL END
    WHERE r.redacted_at IS NOT NULL AND (item->>'kind'='support' AND item->>'message' IS DISTINCT FROM r.message
      OR item->>'kind'='support_events' AND item->>'text' IS NOT NULL AND item->>'text' IS DISTINCT FROM r.message));
$function$;
-- BEFORE and deferred checks bind the immutable snapshot, current request, own proof,
-- exact command and sanitized audit. References label actual lawful review, not proof of external facts.
CREATE FUNCTION app_private.guard_rights_release()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.customer_rights_requests; disclosure app_private.customer_rights_disclosures;
  proof app_private.staff_mfa_verifications; own_session app_private.staff_sessions; observed timestamptz;
BEGIN
  observed:=clock_timestamp();
  SELECT * INTO proof FROM app_private.staff_mfa_verifications WHERE challenge_id=NEW.challenge_id;
  own_session:=app_private.require_rights_actor(proof.session_digest,NEW.actor_id,proof.auth_session_id);
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=NEW.request_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target.customer_id::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=NEW.request_id FOR UPDATE;
  SELECT * INTO disclosure FROM app_private.customer_rights_disclosures WHERE id=NEW.disclosure_id AND request_id=NEW.request_id;
  IF target.id IS NULL OR target.status<>'reviewing' OR target.request_type NOT IN('access','export') OR target.version<>NEW.request_version
    OR target.review_reference IS NULL OR target.review_due_at IS NULL OR disclosure.id IS NULL OR disclosure.request_version<>target.version
    OR disclosure.page_snapshot IS NULL OR NOT app_private.rights_page_available(disclosure.page_snapshot)
    OR disclosure.page_digest<>encode(sha256(convert_to(disclosure.page_snapshot::text,'UTF8')),'hex')
    OR NEW.created_at<disclosure.created_at OR NEW.created_at>observed OR NEW.created_at<=observed-interval '10 seconds'
    OR proof.user_id IS DISTINCT FROM NEW.actor_id OR proof.factor_id IS DISTINCT FROM own_session.auth_factor_id
    OR proof.operation IS DISTINCT FROM 'rights.release_page' OR proof.target_key IS DISTINCT FROM NEW.request_id::text
    OR proof.membership_command_digest IS DISTINCT FROM encode(sha256(convert_to(NEW.command::text,'UTF8')),'hex')
    OR proof.verified_at<=observed-interval '60 seconds' OR proof.verified_at>NEW.created_at OR proof.expires_at<=observed THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current owned reviewed page and fresh own proof required'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(NEW.command))<>8
    OR NOT(NEW.command ?& ARRAY['kind','id','version','disclosureId','pageDigest','reviewReference','lawfulBasisReference','notice'])
    OR NEW.command->>'kind' IS DISTINCT FROM 'release_page' OR jsonb_typeof(NEW.command->'id') IS DISTINCT FROM 'string'
    OR (NEW.command->>'id')::uuid IS DISTINCT FROM NEW.request_id OR jsonb_typeof(NEW.command->'version') IS DISTINCT FROM 'number'
    OR NEW.command->>'version' !~ '^[1-9][0-9]{0,14}$' OR (NEW.command->>'version')::bigint<>NEW.request_version
    OR jsonb_typeof(NEW.command->'disclosureId') IS DISTINCT FROM 'string' OR (NEW.command->>'disclosureId')::uuid IS DISTINCT FROM NEW.disclosure_id
    OR jsonb_typeof(NEW.command->'pageDigest') IS DISTINCT FROM 'string' OR NEW.command->>'pageDigest' IS DISTINCT FROM disclosure.page_digest
    OR jsonb_typeof(NEW.command->'reviewReference') IS DISTINCT FROM 'string' OR jsonb_typeof(NEW.command->'lawfulBasisReference') IS DISTINCT FROM 'string'
    OR EXISTS(SELECT 1 FROM unnest(ARRAY[NEW.command->>'reviewReference',NEW.command->>'lawfulBasisReference']) AS refs(value)
      WHERE length(btrim(value)) NOT BETWEEN 1 AND 200 OR value<>btrim(value) OR value ~ '[[:cntrl:]]')
    OR NEW.command->>'reviewReference'=NEW.command->>'lawfulBasisReference'
    OR NEW.command->>'reviewReference' IN(target.review_reference,disclosure.review_reference)
    OR NEW.command->>'lawfulBasisReference' IN(target.review_reference,disclosure.review_reference)
    OR jsonb_typeof(NEW.command->'notice') IS DISTINCT FROM 'string' OR length(btrim(NEW.command->>'notice')) NOT BETWEEN 10 AND 2000
    OR NEW.command->>'notice'<>btrim(NEW.command->>'notice') OR NEW.command->>'notice' ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact distinct lawful account-release command required'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.customer_rights_releases r WHERE r.request_id=NEW.request_id AND r.id<>NEW.id
    AND (r.command->>'reviewReference' IN(NEW.command->>'reviewReference',NEW.command->>'lawfulBasisReference')
      OR r.command->>'lawfulBasisReference' IN(NEW.command->>'reviewReference',NEW.command->>'lawfulBasisReference'))) THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Distinct page-release reviews required'; END IF;
  IF TG_WHEN='AFTER' AND NOT EXISTS(SELECT 1 FROM app_private.audit_events WHERE actor_id=NEW.actor_id AND operation='rights.release_page'
    AND target_id=NEW.request_id AND outcome='committed' AND safe_details=jsonb_build_object('version',NEW.request_version,'scope',disclosure.scope,'rowCount',disclosure.row_count)
    AND recorded_at>=NEW.created_at AND recorded_at<=observed) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Atomic sanitized release audit required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER rights_release_insert BEFORE INSERT ON app_private.customer_rights_releases FOR EACH ROW EXECUTE FUNCTION app_private.guard_rights_release();
CREATE CONSTRAINT TRIGGER rights_release_commit AFTER INSERT ON app_private.customer_rights_releases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.guard_rights_release();
CREATE FUNCTION app_private.rights_release_projection(p_row app_private.customer_rights_releases)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',p_row.id,'disclosureId',p_row.disclosure_id,'requestVersion',p_row.request_version,
    'pageDigest',p_row.command->>'pageDigest','notice',p_row.command->>'notice','releasedAt',p_row.created_at);
$function$;
ALTER FUNCTION app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO rights_change_before_release;
REVOKE ALL ON FUNCTION app_private.rights_change_before_release(text,uuid,uuid,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE FUNCTION app_private.rights_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.customer_rights_requests; disclosure app_private.customer_rights_disclosures;
  receipt app_private.customer_rights_releases; target_customer uuid; observed timestamptz; verified timestamptz;
BEGIN
  IF p_command->>'kind' IS DISTINCT FROM 'release_page' THEN RETURN app_private.rights_change_before_release(p_handle,p_actor,p_session,p_command,p_challenge,p_factor); END IF;
  own_session:=app_private.require_rights_actor(p_handle,p_actor,p_session);
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>8192 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded release command required'; END IF;
  SELECT customer_id INTO target_customer FROM app_private.customer_rights_requests WHERE id=(p_command->>'id')::uuid;
  IF target_customer IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Rights request unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||target_customer::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=(p_command->>'id')::uuid FOR UPDATE;
  SELECT * INTO disclosure FROM app_private.customer_rights_disclosures WHERE id=(p_command->>'disclosureId')::uuid AND request_id=target.id;
  observed:=clock_timestamp();
  SELECT verified_at INTO verified FROM app_auth_bridge.mfa_challenges WHERE id=p_challenge AND factor_id=p_factor AND isfinite(verified_at)
    AND verified_at>observed-interval '60 seconds' AND verified_at<=observed;
  IF verified IS NULL OR p_factor IS DISTINCT FROM own_session.auth_factor_id THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh own release verification required'; END IF;
  INSERT INTO app_private.staff_mfa_verifications(challenge_id,session_digest,user_id,auth_session_id,factor_id,operation,target_key,verified_at,expires_at,membership_command_digest)
    VALUES(p_challenge,p_handle,p_actor,p_session,p_factor,'rights.release_page',target.id::text,verified,verified+interval '5 minutes',encode(sha256(convert_to(p_command::text,'UTF8')),'hex'));
  INSERT INTO app_private.customer_rights_releases(disclosure_id,request_id,request_version,actor_id,challenge_id,command,created_at)
    VALUES((p_command->>'disclosureId')::uuid,target.id,(p_command->>'version')::bigint,p_actor,p_challenge,p_command,observed) RETURNING * INTO receipt;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'rights.release_page',target.id,'committed',jsonb_build_object('version',target.version,'scope',disclosure.scope,'rowCount',disclosure.row_count));
  PERFORM app_private.require_rights_actor(p_handle,p_actor,p_session);
  RETURN jsonb_build_object('state','released','operation','release_page','record',app_private.rights_summary(target),
    'page',disclosure.page_snapshot,'disclosure',app_private.rights_disclosure_projection(disclosure),'release',app_private.rights_release_projection(receipt));
END;
$function$;
ALTER FUNCTION app_private.customer_read(text) RENAME TO customer_read_before_rights_release;
REVOKE ALL ON FUNCTION app_private.customer_read_before_rights_release(text) FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
CREATE FUNCTION app_private.customer_read(p_payload text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE data jsonb; context app_private.customer_operation_contexts; target app_private.customer_rights_requests;
  cursor_time timestamptz; cursor_id uuid; receipt app_private.customer_rights_releases; next_id uuid; result jsonb;
BEGIN
  IF p_payload IS NULL OR octet_length(p_payload)>16384 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded owned read required'; END IF;
  data:=p_payload::jsonb;
  IF NOT(data ? 'rightsDelivery') THEN RETURN app_private.customer_read_before_rights_release(p_payload); END IF;
  context:=app_private.consume_customer_operation('read');
  data:=app_private.customer_validate_payload(context,p_payload,ARRAY['kind','rightsDelivery']);
  IF jsonb_typeof(data->'rightsDelivery') IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(data->'rightsDelivery'))<>2
    OR NOT((data->'rightsDelivery') ?& ARRAY['id','after']) OR jsonb_typeof(data->'rightsDelivery'->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(data->'rightsDelivery'->'after') NOT IN('null','string') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact owned release cursor required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||context.user_id::text,0));
  SELECT * INTO target FROM app_private.customer_rights_requests WHERE id=(data->'rightsDelivery'->>'id')::uuid AND customer_id=context.user_id FOR UPDATE;
  IF target.id IS NULL OR target.request_type NOT IN('access','export') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Owned access/export request required'; END IF;
  cursor_id:=(data->'rightsDelivery'->>'after')::uuid;
  IF cursor_id IS NOT NULL THEN
    SELECT created_at INTO cursor_time FROM app_private.customer_rights_releases WHERE id=cursor_id AND request_id=target.id;
    IF cursor_time IS NULL OR NOT isfinite(cursor_time) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same-request release cursor required'; END IF;
  END IF;
  SELECT * INTO receipt FROM app_private.customer_rights_releases WHERE request_id=target.id
    AND (cursor_id IS NULL OR (created_at,id)<(cursor_time,cursor_id)) ORDER BY created_at DESC,id DESC LIMIT 1;
  IF receipt.id IS NOT NULL AND EXISTS(SELECT 1 FROM app_private.customer_rights_releases WHERE request_id=target.id
    AND (created_at,id)<(receipt.created_at,receipt.id)) THEN next_id:=receipt.id; END IF;
  IF receipt.id IS NOT NULL AND NOT app_private.rights_page_available((SELECT page_snapshot FROM app_private.customer_rights_disclosures WHERE id=receipt.disclosure_id)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained page unavailable after lawful support redaction'; END IF;
  result:=jsonb_build_object('state','rights_delivery','id',target.id,'release',CASE WHEN receipt.id IS NULL THEN NULL ELSE app_private.rights_release_projection(receipt) END,
    'page',(SELECT page_snapshot FROM app_private.customer_rights_disclosures WHERE id=receipt.disclosure_id),'next',next_id);
  PERFORM app_private.require_live_customer(context.user_id,context.session_id,context.verified_email,context.expires_at);
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.capture_rights_page(),app_private.guard_rights_release(),app_private.rights_page_available(jsonb),
  app_private.rights_release_projection(app_private.customer_rights_releases),app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid),app_private.customer_read(text)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_support,stratum_rights;
GRANT EXECUTE ON FUNCTION app_private.rights_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_rights;
GRANT EXECUTE ON FUNCTION app_private.customer_read(text) TO stratum_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
