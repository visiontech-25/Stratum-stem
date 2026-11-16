-- Inquiry delivery evidence/privacy lifecycle. Authored 2026-11-10; NOT VERIFIED/NOT RUN.
-- Forward change after roles0021/migration0015/grants0022. Preserve original eight and 0015 on disk.
-- Only the existing inquiries/inquiry_messages tables; no additional runtime capability or table.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
ALTER TABLE app_private.inquiries
  ADD COLUMN retention_due_at timestamptz,
  ADD COLUMN retention_review_reference text CHECK(length(retention_review_reference) BETWEEN 1 AND 200),
  ADD COLUMN legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN hold_review_reference text CHECK(length(hold_review_reference) BETWEEN 1 AND 200),
  ADD COLUMN anonymized_at timestamptz;
ALTER TABLE app_private.inquiries ADD CONSTRAINT inquiry_retention_pair
  CHECK((retention_due_at IS NULL)=(retention_review_reference IS NULL));
ALTER TABLE app_private.inquiries ADD CONSTRAINT inquiry_anonymous_content
  CHECK(anonymized_at IS NULL OR (email='redacted@invalid.example' AND name='' AND message='[redacted]' AND status='handled' AND NOT legal_hold));
ALTER TABLE app_private.inquiry_messages
  ADD COLUMN command_digest text,
  ADD COLUMN delivery_events jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(delivery_events)='array' AND jsonb_array_length(delivery_events)<=128),
  ADD COLUMN redacted_at timestamptz;
DROP TRIGGER inquiry_message_guard ON app_private.inquiry_messages;
UPDATE app_private.inquiry_messages SET command_digest=encode(sha256(convert_to(command::text,'UTF8')),'hex');
ALTER TABLE app_private.inquiry_messages ALTER COLUMN command_digest SET NOT NULL;
ALTER TABLE app_private.inquiry_messages ADD CONSTRAINT inquiry_command_digest CHECK(command_digest ~ '^[a-f0-9]{64}$');
ALTER TABLE app_private.inquiry_messages DROP CONSTRAINT inquiry_messages_kind_check;
ALTER TABLE app_private.inquiry_messages ADD CONSTRAINT inquiry_messages_kind_check
  CHECK(kind IN('reply','verification','status','send','cancel_message','retention','hold','anonymize','export'));
ALTER TABLE app_private.inquiry_messages DROP CONSTRAINT inquiry_messages_delivery_check;
ALTER TABLE app_private.inquiry_messages ADD CONSTRAINT inquiry_messages_delivery_check
  CHECK(delivery IN('queued','blocked_verification','attempted_unknown','provider_accepted','provider_delivered','failed','bounced','complained','cancelled','not_mail'));
CREATE INDEX inquiry_delivery_event_ids ON app_private.inquiry_messages USING gin(delivery_events jsonb_path_ops);

-- Existing INSERT callers need no signature change; the digest precedes evidence immutability.
CREATE FUNCTION app_private.inquiry_command_digest_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  NEW.command_digest:=encode(sha256(convert_to(NEW.command::text,'UTF8')),'hex');
  RETURN NEW;
END;
$function$;
CREATE TRIGGER inquiry_command_digest_insert BEFORE INSERT ON app_private.inquiry_messages
  FOR EACH ROW EXECUTE FUNCTION app_private.inquiry_command_digest_insert();

CREATE OR REPLACE FUNCTION app_private.guard_inquiry_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF TG_OP IN('DELETE','TRUNCATE') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry history is protected'; END IF;
  IF TG_TABLE_NAME='inquiries' THEN
    IF NEW.version<>OLD.version+1 OR OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at
      OR OLD.anonymized_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry history is immutable'; END IF;
    IF OLD.anonymized_at IS NULL AND NEW.anonymized_at IS NOT NULL THEN
      IF NEW.email<>'redacted@invalid.example' OR NEW.name<>'' OR NEW.message<>'[redacted]'
        OR NEW.status<>'handled' OR OLD.status<>'handled' OR OLD.legal_hold OR NEW.legal_hold
        OR OLD.retention_due_at IS NULL OR OLD.retention_due_at>clock_timestamp()
        OR (to_jsonb(NEW)-ARRAY['email','name','message','version','anonymized_at']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['email','name','message','version','anonymized_at']) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Reviewed anonymization required'; END IF;
    ELSIF (to_jsonb(NEW)-ARRAY['status','version','verified_at','handled_at','retention_due_at','retention_review_reference','legal_hold','hold_review_reference']) IS DISTINCT FROM
          (to_jsonb(OLD)-ARRAY['status','version','verified_at','handled_at','retention_due_at','retention_review_reference','legal_hold','hold_review_reference']) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry original is immutable';
    END IF;
  ELSE
    IF OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL THEN
      IF NOT EXISTS(SELECT 1 FROM app_private.inquiries WHERE id=NEW.inquiry_id AND anonymized_at=NEW.redacted_at)
        OR NEW.text<>'' OR NEW.command IS DISTINCT FROM jsonb_build_object('kind',OLD.command->>'kind','redacted',true,'digest',OLD.command_digest)
        OR NEW.verification_digest IS NOT NULL OR NEW.verification_expires_at IS NOT NULL
        OR NEW.authorized_by IS NOT NULL OR NEW.authorization_expires_at IS NOT NULL
        OR NEW.delivery IS DISTINCT FROM (CASE WHEN OLD.delivery IN('queued','blocked_verification') THEN 'cancelled' ELSE OLD.delivery END)
        OR (to_jsonb(NEW)-ARRAY['text','command','redacted_at','verification_digest','verification_expires_at','authorized_by','authorization_expires_at','delivery']) IS DISTINCT FROM
           (to_jsonb(OLD)-ARRAY['text','command','redacted_at','verification_digest','verification_expires_at','authorized_by','authorization_expires_at','delivery']) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Complete inquiry redaction required'; END IF;
    ELSIF (to_jsonb(NEW)-ARRAY['delivery','authorized_by','authorization_expires_at','attempt_id','attempted_at','provider_id','verification_digest','verification_expires_at','verification_consumed_at','delivery_events']) IS DISTINCT FROM
          (to_jsonb(OLD)-ARRAY['delivery','authorized_by','authorization_expires_at','attempt_id','attempted_at','provider_id','verification_digest','verification_expires_at','verification_consumed_at','delivery_events'])
      OR OLD.redacted_at IS NOT NULL AND (to_jsonb(NEW)-ARRAY['delivery','provider_id','delivery_events']) IS DISTINCT FROM
        (to_jsonb(OLD)-ARRAY['delivery','provider_id','delivery_events']) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry evidence is immutable';
    END IF;
    IF OLD.attempt_id IS NOT NULL AND (NEW.attempt_id IS DISTINCT FROM OLD.attempt_id OR NEW.attempted_at IS DISTINCT FROM OLD.attempted_at)
      OR OLD.provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM OLD.provider_id
      OR OLD.verification_consumed_at IS NOT NULL AND NEW.verification_consumed_at IS DISTINCT FROM OLD.verification_consumed_at
      OR jsonb_array_length(NEW.delivery_events) NOT BETWEEN jsonb_array_length(OLD.delivery_events) AND jsonb_array_length(OLD.delivery_events)+1
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(OLD.delivery_events) WITH ORDINALITY e(value,position)
        WHERE NEW.delivery_events->(e.position::integer-1) IS DISTINCT FROM e.value)
      OR (OLD.delivery='complained' AND NEW.delivery<>'complained')
      OR (OLD.delivery='bounced' AND NEW.delivery NOT IN('bounced','complained'))
      OR (OLD.delivery='failed' AND NEW.delivery NOT IN('failed','bounced','complained'))
      OR (OLD.delivery='provider_delivered' AND NEW.delivery NOT IN('provider_delivered','failed','bounced','complained'))
      OR OLD.attempt_id IS NOT NULL AND NEW.delivery IN('queued','blocked_verification','cancelled') THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Attempt evidence is permanent'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER inquiry_message_guard BEFORE UPDATE OR DELETE ON app_private.inquiry_messages
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_evidence();

CREATE OR REPLACE FUNCTION app_private.inquiry_detail(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT app_private.inquiry_summary(i.id)||jsonb_build_object('email',i.email,'name',i.name,'message',i.message,
    'retentionDueAt',i.retention_due_at,'retentionReviewReference',i.retention_review_reference,
    'legalHold',i.legal_hold,'holdReviewReference',i.hold_review_reference,'anonymizedAt',i.anonymized_at,
    'messages',COALESCE((SELECT jsonb_agg(v.item ORDER BY v.created_at DESC,v.id DESC) FROM
      (SELECT m.id,m.created_at,jsonb_build_object('id',m.id,'kind',m.kind,'text',m.text,'delivery',m.delivery,
        'sendAuthorized',m.authorized_by IS NOT NULL,'createdAt',m.created_at) item
       FROM app_private.inquiry_messages m WHERE m.inquiry_id=i.id AND m.kind IN('reply','verification')
       ORDER BY m.created_at DESC,m.id DESC LIMIT 50) v),'[]'::jsonb),
    'moreMessages',(SELECT count(*)>50 FROM app_private.inquiry_messages m WHERE m.inquiry_id=i.id AND m.kind IN('reply','verification')))
  FROM app_private.inquiries i WHERE i.id=p_id;
$function$;

ALTER FUNCTION app_private.inquiry_read(text,uuid,uuid,jsonb) RENAME TO inquiry_read_core_0015;
REVOKE ALL ON FUNCTION app_private.inquiry_read_core_0015(text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,stratum_inquiry_staff;
CREATE FUNCTION app_private.inquiry_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE ids uuid[];
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_staff');
  PERFORM app_private.require_inquiry_actor(p_handle,p_actor,p_session,false);
  IF p_command IS NOT NULL AND jsonb_typeof(p_command)='object' AND p_command=jsonb_build_object('kind','notices') THEN
    SELECT array_agg(v.id ORDER BY v.created_at DESC,v.id DESC) INTO ids FROM
      (SELECT i.id,i.created_at FROM app_private.inquiries i WHERE (i.anonymized_at IS NULL AND i.status<>'handled'
       OR EXISTS(SELECT 1 FROM app_private.inquiry_messages m WHERE m.inquiry_id=i.id AND m.delivery IN('failed','bounced','complained','attempted_unknown'))
       OR (i.anonymized_at IS NULL AND i.retention_due_at<=clock_timestamp() AND NOT i.legal_hold
         AND EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND membership_kind='cofounder')))
       ORDER BY i.created_at DESC,i.id DESC LIMIT 26) v;
    RETURN jsonb_build_object('state','notices','notices',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'type',CASE WHEN EXISTS(SELECT 1 FROM app_private.inquiry_messages m WHERE m.inquiry_id=v.id AND m.delivery IN('failed','bounced','complained','attempted_unknown'))
        THEN 'inquiry_delivery_attention' WHEN EXISTS(SELECT 1 FROM app_private.inquiries i WHERE i.id=v.id AND i.retention_due_at<=clock_timestamp() AND NOT i.legal_hold AND i.status='handled')
        THEN 'inquiry_retention_attention' ELSE 'inquiry_attention' END,'inquiryId',v.id) ORDER BY v.ordinality)
      FROM unnest(ids[1:25]) WITH ORDINALITY v(id,ordinality)),'[]'::jsonb),'moreAvailable',COALESCE(cardinality(ids)>25,false));
  END IF;
  RETURN app_private.inquiry_read_core_0015(p_handle,p_actor,p_session,p_command);
END;
$function$;

ALTER FUNCTION app_private.inquiry_change(text,uuid,uuid,jsonb,uuid,uuid) RENAME TO inquiry_change_core_0015;
REVOKE ALL ON FUNCTION app_private.inquiry_change_core_0015(text,uuid,uuid,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,stratum_inquiry_staff;
CREATE FUNCTION app_private.inquiry_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.inquiries; operation text; evidence_id uuid:=gen_random_uuid();
  observed timestamptz; due_at timestamptz; reference text; held boolean; export_reply jsonb;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_staff');
  own_session:=app_private.require_inquiry_actor(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>20000
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR (p_command->>'version') !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid inquiry change'; END IF;
  operation:=p_command->>'kind';
  SELECT * INTO target FROM app_private.inquiries WHERE id=(p_command->>'id')::uuid FOR UPDATE;
  IF target.id IS NULL OR target.anonymized_at IS NOT NULL OR target.version<>(p_command->>'version')::bigint OR target.version>=2147483645 THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Inquiry unavailable or stale'; END IF;
  IF operation IN('reply','request_verification','send') AND EXISTS(SELECT 1 FROM app_private.inquiry_messages
    WHERE inquiry_id=target.id AND delivery IN('failed','bounced','complained')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Contact delivery suppressed'; END IF;
  IF operation NOT IN('retention','hold','anonymize','export') THEN
    RETURN app_private.inquiry_change_core_0015(p_handle,p_actor,p_session,p_command,p_challenge,p_factor);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles WHERE id=p_actor AND membership_kind='cofounder' AND is_active)
    OR NOT(p_command ?& ARRAY['kind','id','version']) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Privacy purpose not permitted'; END IF;
  observed:=clock_timestamp();
  IF p_factor IS DISTINCT FROM own_session.auth_factor_id OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges
    WHERE id=p_challenge AND factor_id=p_factor AND verified_at>observed-interval '60 seconds' AND verified_at<=observed)
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.faq_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh privacy verification required'; END IF;
  IF operation IN('retention','hold','anonymize') THEN
    reference:=p_command->>'reviewReference';
    IF jsonb_typeof(p_command->'reviewReference') IS DISTINCT FROM 'string' OR length(btrim(reference)) NOT BETWEEN 1 AND 200
      OR reference ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Review reference required'; END IF;
  END IF;
  IF operation='retention' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>5 OR jsonb_typeof(p_command->'dueAt') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid retention decision'; END IF;
    due_at:=(p_command->>'dueAt')::timestamptz;
    IF NOT isfinite(due_at) OR due_at<target.created_at THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid retention date'; END IF;
  ELSIF operation='hold' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>5 OR jsonb_typeof(p_command->'held') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid hold decision'; END IF;
    held:=(p_command->>'held')::boolean;
  ELSIF operation='anonymize' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR target.status<>'handled' OR target.legal_hold
      OR target.retention_due_at IS NULL OR target.retention_due_at>observed THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Anonymization not due or held'; END IF;
    PERFORM 1 FROM app_private.inquiry_messages WHERE inquiry_id=target.id FOR UPDATE;
    IF EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE inquiry_id=target.id AND
      (delivery='attempted_unknown' OR delivery='provider_accepted' OR authorization_expires_at>observed)) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Unresolved delivery blocks anonymization'; END IF;
  ELSIF operation='export' THEN
    IF (SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ? 'cursor') OR jsonb_typeof(p_command->'cursor') NOT IN('null','string') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid export page'; END IF;
    export_reply:=app_private.inquiry_read_core_0015(p_handle,p_actor,p_session,jsonb_build_object('kind','messages','id',target.id,'cursor',p_command->'cursor'));
  END IF;
  INSERT INTO app_private.inquiry_messages(id,inquiry_id,kind,text,actor_id,handle_digest,auth_session_id,challenge_id,factor_id,command,expected_version,delivery)
    VALUES(evidence_id,target.id,operation,'',p_actor,p_handle,p_session,p_challenge,p_factor,p_command,target.version,'not_mail');
  IF operation='retention' THEN
    UPDATE app_private.inquiries SET version=version+1,retention_due_at=due_at,retention_review_reference=reference WHERE id=target.id;
  ELSIF operation='hold' THEN
    UPDATE app_private.inquiries SET version=version+1,legal_hold=held,hold_review_reference=reference WHERE id=target.id;
  ELSIF operation='anonymize' THEN
    UPDATE app_private.inquiries SET version=version+1,email='redacted@invalid.example',name='',message='[redacted]',anonymized_at=observed WHERE id=target.id;
    UPDATE app_private.inquiry_messages SET text='',command=jsonb_build_object('kind',command->>'kind','redacted',true,'digest',command_digest),redacted_at=observed,
      verification_digest=NULL,verification_expires_at=NULL,authorized_by=NULL,authorization_expires_at=NULL,
      delivery=CASE WHEN delivery IN('queued','blocked_verification') THEN 'cancelled' ELSE delivery END WHERE inquiry_id=target.id;
  ELSE
    UPDATE app_private.inquiries SET version=version+1 WHERE id=target.id;
  END IF;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'inquiry.'||operation,target.id,'committed',jsonb_build_object('version',target.version+1));
  RETURN jsonb_build_object('state','committed','record',app_private.inquiry_detail(target.id),'messageId',NULL)
    ||CASE WHEN operation='export' THEN jsonb_build_object('export',export_reply-'state') ELSE '{}'::jsonb END;
END;
$function$;

ALTER FUNCTION app_private.inquiry_delivery_claim(uuid,uuid,text) RENAME TO inquiry_delivery_claim_core_0015;
REVOKE ALL ON FUNCTION app_private.inquiry_delivery_claim_core_0015(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,stratum_inquiry_delivery;
CREATE FUNCTION app_private.inquiry_delivery_claim(p_message uuid,p_attempt uuid,p_verification_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.inquiries;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_delivery');
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT i.* INTO target FROM app_private.inquiries i JOIN app_private.inquiry_messages m ON m.inquiry_id=i.id WHERE m.id=p_message FOR UPDATE OF i;
  IF target.id IS NULL OR target.anonymized_at IS NOT NULL OR EXISTS(SELECT 1 FROM app_private.inquiry_messages
    WHERE inquiry_id=target.id AND delivery IN('failed','bounced','complained')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Delivery suppressed'; END IF;
  RETURN app_private.inquiry_delivery_claim_core_0015(p_message,p_attempt,p_verification_digest);
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.inquiry_confirm(p_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE mail app_private.inquiry_messages; target app_private.inquiries; target_id uuid; observed timestamptz;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_intake');
  IF p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid contact confirmation'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
  SELECT inquiry_id INTO target_id FROM app_private.inquiry_messages WHERE verification_digest=p_digest;
  SELECT * INTO target FROM app_private.inquiries WHERE id=target_id FOR UPDATE;
  SELECT * INTO mail FROM app_private.inquiry_messages WHERE verification_digest=p_digest FOR UPDATE;
  observed:=clock_timestamp();
  IF target.id IS NULL OR target.anonymized_at IS NOT NULL OR target.verified_at IS NOT NULL OR target.version>=2147483645
    OR mail.id IS NULL OR mail.kind<>'verification' OR mail.delivery NOT IN('provider_accepted','provider_delivered','attempted_unknown')
    OR mail.verification_consumed_at IS NOT NULL OR mail.verification_expires_at IS NULL OR mail.verification_expires_at<=observed
    OR EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE inquiry_id=target.id AND delivery IN('failed','bounced','complained')) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Contact confirmation unavailable'; END IF;
  UPDATE app_private.inquiry_messages SET verification_consumed_at=observed WHERE id=mail.id;
  UPDATE app_private.inquiries SET verified_at=observed,version=version+1 WHERE id=target.id;
  UPDATE app_private.inquiry_messages SET delivery='queued' WHERE inquiry_id=target.id AND kind='reply' AND delivery='blocked_verification';
  INSERT INTO app_private.audit_events(operation,target_id,outcome) VALUES('inquiry.contact_confirmed',target.id,'committed');
  RETURN jsonb_build_object('state','confirmed');
END;
$function$;

-- Retire the old acceptance-only signature; retain its authored definition on disk, not as a runtime grant.
DROP FUNCTION app_private.inquiry_delivery_evidence(uuid,uuid,uuid);
CREATE FUNCTION app_private.inquiry_delivery_evidence(p_evidence jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE mail app_private.inquiry_messages; target app_private.inquiries; event jsonb; occurrence timestamptz; state text; next_state text; duplicate jsonb;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_delivery');
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF p_evidence IS NULL OR jsonb_typeof(p_evidence) IS DISTINCT FROM 'object' OR octet_length(p_evidence::text)>2048
    OR (SELECT count(*) FROM jsonb_object_keys(p_evidence))<>6
    OR NOT(p_evidence ?& ARRAY['messageId','attemptId','providerId','eventId','kind','occurredAt'])
    OR EXISTS(SELECT 1 FROM jsonb_each(p_evidence) e WHERE jsonb_typeof(e.value)<>'string')
    OR p_evidence->>'eventId' !~ '^[A-Za-z0-9_:/-]{1,200}$'
    OR p_evidence->>'kind' NOT IN('provider_accepted','provider_delivered','failed','bounced','complained') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid delivery evidence'; END IF;
  SELECT i.* INTO target FROM app_private.inquiries i JOIN app_private.inquiry_messages m ON m.inquiry_id=i.id
    WHERE m.id=(p_evidence->>'messageId')::uuid FOR UPDATE OF i;
  SELECT * INTO mail FROM app_private.inquiry_messages WHERE id=(p_evidence->>'messageId')::uuid FOR UPDATE;
  occurrence:=(p_evidence->>'occurredAt')::timestamptz; state:=p_evidence->>'kind';
  IF target.id IS NULL OR mail.attempt_id IS DISTINCT FROM (p_evidence->>'attemptId')::uuid
    OR mail.attempt_id IS NULL OR mail.kind NOT IN('reply','verification')
    OR mail.delivery NOT IN('attempted_unknown','provider_accepted','provider_delivered','failed','bounced','complained')
    OR (mail.provider_id IS NOT NULL AND mail.provider_id IS DISTINCT FROM (p_evidence->>'providerId')::uuid)
    OR NOT isfinite(occurrence) OR occurrence<mail.attempted_at-interval '5 minutes' OR occurrence>clock_timestamp()+interval '5 minutes' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Delivery evidence unavailable'; END IF;
  event:=jsonb_build_object('eventId',p_evidence->>'eventId','kind',state,'occurredAt',occurrence,
    'providerId',(p_evidence->>'providerId')::uuid,'attemptId',mail.attempt_id);
  SELECT e.value INTO duplicate FROM app_private.inquiry_messages m CROSS JOIN LATERAL jsonb_array_elements(m.delivery_events) e
    WHERE m.delivery_events @> jsonb_build_array(jsonb_build_object('eventId',p_evidence->>'eventId')) AND e.value->>'eventId'=p_evidence->>'eventId';
  IF duplicate IS NOT NULL THEN
    IF NOT mail.delivery_events @> jsonb_build_array(event) THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Delivery event conflict'; END IF;
    RETURN jsonb_build_object('state','evidence_recorded','id',mail.id,'delivery',mail.delivery);
  END IF;
  IF jsonb_array_length(mail.delivery_events)>=128 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Delivery evidence capacity reached'; END IF;
  next_state:=CASE WHEN mail.delivery='complained' OR state='complained' THEN 'complained'
    WHEN mail.delivery='bounced' OR state='bounced' THEN 'bounced'
    WHEN mail.delivery='failed' OR state='failed' THEN 'failed'
    WHEN mail.delivery='provider_delivered' OR state='provider_delivered' THEN 'provider_delivered' ELSE 'provider_accepted' END;
  UPDATE app_private.inquiry_messages SET provider_id=(p_evidence->>'providerId')::uuid,delivery=next_state,
    delivery_events=delivery_events||jsonb_build_array(event) WHERE id=mail.id;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details)
    VALUES('inquiry.delivery_evidence',mail.inquiry_id,'committed',jsonb_build_object('messageId',mail.id,'attemptId',mail.attempt_id,'kind',state));
  RETURN jsonb_build_object('state','evidence_recorded','id',mail.id,'delivery',next_state);
END;
$function$;

REVOKE ALL ON FUNCTION app_private.inquiry_command_digest_insert(),app_private.inquiry_read(text,uuid,uuid,jsonb),
  app_private.inquiry_change(text,uuid,uuid,jsonb,uuid,uuid),app_private.inquiry_delivery_claim(uuid,uuid,text),app_private.inquiry_delivery_evidence(jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,
    stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;
GRANT EXECUTE ON FUNCTION app_private.inquiry_read(text,uuid,uuid,jsonb),app_private.inquiry_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_inquiry_staff;
GRANT EXECUTE ON FUNCTION app_private.inquiry_delivery_claim(uuid,uuid,text),app_private.inquiry_delivery_evidence(jsonb) TO stratum_inquiry_delivery;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
