-- Cohesive private inquiry/intake/reply/delivery source. Authored 2026-11-10; NOT VERIFIED/NOT RUN.
-- After original-eight/earlier branches and permissions/0021_inquiry_roles.sql.
-- Only two tables: inquiries; inquiry_messages also stores immutable operation/MFA evidence and mail outbox.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.inquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), receipt uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  submission_key uuid NOT NULL UNIQUE, request_digest text NOT NULL CHECK(request_digest ~ '^[a-f0-9]{64}$'),
  source text NOT NULL CHECK(source IN('contact','home')), interest text NOT NULL CHECK(interest IN('general','studio','academy')),
  email text NOT NULL CHECK(length(email) BETWEEN 3 AND 254 AND email ~ '^[!-~]+$' AND email !~ '[[:cntrl:]]'),
  name text NOT NULL CHECK(length(name)<=100 AND name !~ '[[:cntrl:]]'),
  message text NOT NULL CHECK(length(message) BETWEEN 1 AND 4000 AND translate(message,E'\t\n\r','') !~ '[[:cntrl:]]'),
  status text NOT NULL DEFAULT 'new' CHECK(status IN('new','in_progress','handled')),
  version integer NOT NULL DEFAULT 1 CHECK(version BETWEEN 1 AND 2147483645),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  verified_at timestamptz, handled_at timestamptz
);
CREATE INDEX inquiries_queue ON app_private.inquiries(created_at DESC,id DESC);
CREATE TABLE app_private.inquiry_messages (
  id uuid PRIMARY KEY, inquiry_id uuid NOT NULL REFERENCES app_private.inquiries(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK(kind IN('reply','verification','status','send','cancel_message')),
  text text NOT NULL CHECK(length(text)<=4000 AND translate(text,E'\t\n\r','') !~ '[[:cntrl:]]'),
  actor_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  handle_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  auth_session_id uuid NOT NULL, challenge_id uuid NOT NULL UNIQUE, factor_id uuid NOT NULL,
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object' AND octet_length(command::text)<=20000),
  expected_version integer NOT NULL, target_message_id uuid REFERENCES app_private.inquiry_messages(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  delivery text NOT NULL CHECK(delivery IN('queued','blocked_verification','attempted_unknown','provider_accepted','failed','bounced','cancelled','not_mail')),
  authorized_by uuid REFERENCES app_private.inquiry_messages(id) ON DELETE RESTRICT, authorization_expires_at timestamptz,
  attempt_id uuid UNIQUE, attempted_at timestamptz, provider_id uuid,
  verification_digest text UNIQUE CHECK(verification_digest ~ '^[a-f0-9]{64}$'), verification_expires_at timestamptz,
  verification_consumed_at timestamptz,
  CHECK((kind IN('reply','verification'))=(delivery<>'not_mail'))
);
CREATE INDEX inquiry_messages_queue ON app_private.inquiry_messages(inquiry_id,created_at DESC,id DESC);
ALTER TABLE app_private.inquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.inquiry_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.inquiries,app_private.inquiry_messages FROM PUBLIC,anon,authenticated,service_role,
  stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,
  stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;

CREATE FUNCTION app_private.require_inquiry_role(p_role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  IF p_role NOT IN('stratum_inquiry_intake','stratum_inquiry_staff','stratum_inquiry_delivery')
    OR pg_catalog.current_setting('role') IS DISTINCT FROM p_role OR session_user=current_user
    OR NOT pg_catalog.pg_has_role(session_user,p_role,'MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry capability unavailable';
  END IF;
END;
$function$;
CREATE FUNCTION app_private.require_inquiry_actor(p_handle text,p_actor uuid,p_session uuid,p_write boolean)
RETURNS app_private.staff_sessions LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  PERFORM 1 FROM app_private.staff_sessions WHERE handle_digest=p_handle FOR UPDATE;
  own_session:=app_private.require_live_staff_session(p_handle,p_actor,p_session);
  IF NOT EXISTS(SELECT 1 FROM app_private.profiles p WHERE p.id=p_actor AND p.is_active
    AND (p.membership_kind='cofounder' OR ((NOT p_write OR p.role='editor')
      AND EXISTS(SELECT 1 FROM app_private.member_permissions WHERE user_id=p.id AND section='inquiries')))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry purpose not permitted';
  END IF;
  RETURN own_session;
END;
$function$;
CREATE FUNCTION app_private.inquiry_submit(p_submission jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE original app_private.inquiries; digest text; submission uuid;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_intake');
  IF p_submission IS NULL OR jsonb_typeof(p_submission) IS DISTINCT FROM 'object'
    OR octet_length(p_submission::text)>20000 OR (SELECT count(*) FROM jsonb_object_keys(p_submission))<>6
    OR NOT(p_submission ?& ARRAY['submissionKey','source','email','name','interest','message'])
    OR EXISTS(SELECT 1 FROM jsonb_each(p_submission) e WHERE jsonb_typeof(e.value)<>'string')
    OR (p_submission->>'submissionKey') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR p_submission->>'source' NOT IN('contact','home') OR p_submission->>'interest' NOT IN('general','studio','academy')
    OR length(p_submission->>'email') NOT BETWEEN 3 AND 254 OR p_submission->>'email' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR length(p_submission->>'name')>100 OR length(pg_catalog.btrim(p_submission->>'message')) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid inquiry submission';
  END IF;
  submission:=(p_submission->>'submissionKey')::uuid;
  digest:=pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_submission::text,'UTF8')),'hex');
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('inquiry-submit:'||submission::text,0));
  SELECT * INTO original FROM app_private.inquiries WHERE submission_key=submission FOR UPDATE;
  IF original.id IS NOT NULL THEN
    IF original.request_digest<>digest THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Inquiry submission conflict'; END IF;
    RETURN jsonb_build_object('state','received','receipt',original.receipt);
  END IF;
  INSERT INTO app_private.inquiries(submission_key,request_digest,source,interest,email,name,message)
    VALUES(submission,digest,p_submission->>'source',p_submission->>'interest',p_submission->>'email',p_submission->>'name',p_submission->>'message')
    RETURNING * INTO original;
  INSERT INTO app_private.audit_events(operation,target_id,outcome,safe_details)
    VALUES('inquiry.submit',original.id,'committed',jsonb_build_object('source',original.source));
  RETURN jsonb_build_object('state','received','receipt',original.receipt);
END;
$function$;
CREATE FUNCTION app_private.inquiry_summary(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
  SELECT jsonb_build_object('id',id,'version',version,'status',status,'createdAt',created_at,'source',source,
    'interest',interest,'contactVerified',verified_at IS NOT NULL) FROM app_private.inquiries WHERE id=p_id;
$function$;
CREATE FUNCTION app_private.inquiry_detail(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
  SELECT app_private.inquiry_summary(i.id)||jsonb_build_object('email',i.email,'name',i.name,'message',i.message,
    'messages',COALESCE((SELECT jsonb_agg(v.item ORDER BY v.created_at DESC,v.id DESC) FROM
      (SELECT m.id,m.created_at,jsonb_build_object('id',m.id,'kind',m.kind,'text',m.text,'delivery',m.delivery,'sendAuthorized',m.authorized_by IS NOT NULL,'createdAt',m.created_at) item
       FROM app_private.inquiry_messages m WHERE m.inquiry_id=i.id AND m.kind IN('reply','verification')
       ORDER BY m.created_at DESC,m.id DESC LIMIT 50) v),'[]'::jsonb),
    'moreMessages',(SELECT count(*)>50 FROM app_private.inquiry_messages m WHERE m.inquiry_id=i.id AND m.kind IN('reply','verification')))
  FROM app_private.inquiries i WHERE i.id=p_id;
$function$;
CREATE FUNCTION app_private.inquiry_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE operation text; target uuid; cursor_row app_private.inquiries; message_cursor app_private.inquiry_messages;
  ids uuid[]; next_id uuid;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_staff');
  PERFORM app_private.require_inquiry_actor(p_handle,p_actor,p_session,false);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>512
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid inquiry read'; END IF;
  operation:=p_command->>'kind';
  IF operation='detail' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=2 AND p_command ?& ARRAY['kind','id']
    AND jsonb_typeof(p_command->'id')='string' THEN
    target:=(p_command->>'id')::uuid;
    IF NOT EXISTS(SELECT 1 FROM app_private.inquiries WHERE id=target) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry unavailable'; END IF;
    RETURN jsonb_build_object('state','detail','record',app_private.inquiry_detail(target));
  ELSIF operation='messages' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=3
    AND p_command ?& ARRAY['kind','id','cursor'] AND jsonb_typeof(p_command->'id')='string'
    AND jsonb_typeof(p_command->'cursor') IN('null','string') THEN
    target:=(p_command->>'id')::uuid;
    IF NOT EXISTS(SELECT 1 FROM app_private.inquiries WHERE id=target) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry unavailable'; END IF;
    IF p_command->'cursor'<>'null'::jsonb THEN
      SELECT * INTO message_cursor FROM app_private.inquiry_messages
        WHERE id=(p_command->>'cursor')::uuid AND inquiry_id=target AND kind IN('reply','verification');
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid message cursor'; END IF;
    END IF;
    SELECT array_agg(v.id ORDER BY v.created_at DESC,v.id DESC) INTO ids FROM
      (SELECT id,created_at FROM app_private.inquiry_messages WHERE inquiry_id=target AND kind IN('reply','verification')
       AND (message_cursor.id IS NULL OR (created_at,id)<(message_cursor.created_at,message_cursor.id))
       ORDER BY created_at DESC,id DESC LIMIT 51) v;
    IF cardinality(ids)>50 THEN next_id:=ids[50]; END IF;
    RETURN jsonb_build_object('state','messages','inquiryId',target,'messages',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id',m.id,'kind',m.kind,'text',m.text,'delivery',m.delivery,'sendAuthorized',m.authorized_by IS NOT NULL,'createdAt',m.created_at) ORDER BY v.ordinality)
      FROM unnest(ids[1:50]) WITH ORDINALITY v(id,ordinality) JOIN app_private.inquiry_messages m ON m.id=v.id),'[]'::jsonb),
      'nextCursor',next_id);
  ELSIF operation='list' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=3 AND p_command ?& ARRAY['kind','cursor','status']
    AND (jsonb_typeof(p_command->'cursor') IN('null','string'))
    AND (p_command->'status'='null'::jsonb OR jsonb_typeof(p_command->'status')='string' AND p_command->>'status' IN('new','in_progress','handled')) THEN
    IF p_command->'cursor'<>'null'::jsonb THEN
      SELECT * INTO cursor_row FROM app_private.inquiries WHERE id=(p_command->>'cursor')::uuid;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid inquiry cursor'; END IF;
    END IF;
    SELECT array_agg(v.id ORDER BY v.created_at DESC,v.id DESC) INTO ids FROM
      (SELECT id,created_at FROM app_private.inquiries WHERE (p_command->'status'='null'::jsonb OR status=p_command->>'status')
       AND (cursor_row.id IS NULL OR (created_at,id)<(cursor_row.created_at,cursor_row.id))
       ORDER BY created_at DESC,id DESC LIMIT 26) v;
    IF cardinality(ids)>25 THEN next_id:=ids[25]; END IF;
    RETURN jsonb_build_object('state','listed','records',COALESCE((SELECT jsonb_agg(app_private.inquiry_summary(v.id) ORDER BY v.ordinality)
      FROM unnest(ids[1:25]) WITH ORDINALITY v(id,ordinality)),'[]'::jsonb),'nextCursor',next_id);
  ELSIF operation='notices' AND (SELECT count(*) FROM jsonb_object_keys(p_command))=1 THEN
    SELECT array_agg(v.id ORDER BY v.created_at DESC,v.id DESC) INTO ids FROM
      (SELECT i.id,i.created_at FROM app_private.inquiries i WHERE i.status<>'handled' OR EXISTS
       (SELECT 1 FROM app_private.inquiry_messages m WHERE m.inquiry_id=i.id AND m.delivery IN('failed','bounced','attempted_unknown'))
       ORDER BY i.created_at DESC,i.id DESC LIMIT 26) v;
    RETURN jsonb_build_object('state','notices','notices',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'type',CASE WHEN EXISTS(SELECT 1 FROM app_private.inquiry_messages m WHERE m.inquiry_id=v.id
       AND m.delivery IN('failed','bounced','attempted_unknown')) THEN 'inquiry_delivery_attention' ELSE 'inquiry_attention' END,
      'inquiryId',v.id) ORDER BY v.ordinality) FROM unnest(ids[1:25]) WITH ORDINALITY v(id,ordinality)),'[]'::jsonb),
      'moreAvailable',COALESCE(cardinality(ids)>25,false));
  END IF;
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid inquiry read operation';
END;
$function$;
CREATE FUNCTION app_private.inquiry_change(p_handle text,p_actor uuid,p_session uuid,p_command jsonb,p_challenge uuid,p_factor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE own_session app_private.staff_sessions; target app_private.inquiries; mail app_private.inquiry_messages;
  operation text; evidence_id uuid:=gen_random_uuid(); target_mail uuid; text_value text:=''; observed timestamptz;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_staff');
  own_session:=app_private.require_inquiry_actor(p_handle,p_actor,p_session,true);
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>20000
    OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'version') IS DISTINCT FROM 'number' OR (p_command->>'version') !~ '^[0-9]{1,10}$' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid inquiry change'; END IF;
  operation:=p_command->>'kind';
  IF operation NOT IN('status','reply','request_verification','send','cancel_message')
    OR NOT(p_command ?& ARRAY['kind','id','version'])
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>(CASE WHEN operation='request_verification' THEN 3 ELSE 4 END)
    OR operation='status' AND (jsonb_typeof(p_command->'status') IS DISTINCT FROM 'string' OR p_command->>'status' NOT IN('new','in_progress','handled'))
    OR operation='reply' AND (jsonb_typeof(p_command->'text') IS DISTINCT FROM 'string' OR length(btrim(p_command->>'text')) NOT BETWEEN 1 AND 4000)
    OR operation IN('send','cancel_message') AND jsonb_typeof(p_command->'messageId') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid inquiry operation'; END IF;
  SELECT * INTO target FROM app_private.inquiries WHERE id=(p_command->>'id')::uuid FOR UPDATE;
  IF target.id IS NULL OR target.version<>(p_command->>'version')::bigint OR target.version>=2147483645 THEN
    RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Inquiry version conflict'; END IF;
  observed:=pg_catalog.clock_timestamp();
  IF p_factor IS DISTINCT FROM own_session.auth_factor_id OR NOT EXISTS(SELECT 1 FROM app_auth_bridge.mfa_challenges
    WHERE id=p_challenge AND factor_id=p_factor AND verified_at>observed-interval '60 seconds' AND verified_at<=observed)
    OR EXISTS(SELECT 1 FROM app_private.staff_mfa_verifications WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.media_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.profile_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.plan_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.legal_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.policy_mfa_uses WHERE challenge_id=p_challenge)
    OR EXISTS(SELECT 1 FROM app_private.faq_mfa_uses WHERE challenge_id=p_challenge) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fresh inquiry verification required'; END IF;
  IF operation='reply' THEN text_value:=p_command->>'text';
  ELSIF operation='request_verification' THEN
    IF target.verified_at IS NOT NULL OR EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE inquiry_id=target.id AND kind='verification'
      AND created_at>observed-interval '24 hours') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Contact confirmation unavailable'; END IF;
  ELSIF operation IN('send','cancel_message') THEN
    SELECT * INTO mail FROM app_private.inquiry_messages WHERE id=(p_command->>'messageId')::uuid AND inquiry_id=target.id FOR UPDATE;
    IF mail.id IS NULL OR mail.delivery NOT IN('queued','blocked_verification','failed','bounced','attempted_unknown') THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Inquiry message conflict'; END IF;
    IF operation='cancel_message' AND (mail.delivery NOT IN('queued','blocked_verification') OR mail.attempt_id IS NOT NULL) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Attempted delivery cannot be cancelled'; END IF;
    target_mail:=mail.id;
    IF operation='send' AND (mail.delivery NOT IN('queued','blocked_verification') OR mail.attempt_id IS NOT NULL OR mail.authorized_by IS NOT NULL
      OR mail.kind='reply' AND target.verified_at IS NULL) THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Message cannot be sent'; END IF;
  END IF;
  INSERT INTO app_private.inquiry_messages(id,inquiry_id,kind,text,actor_id,handle_digest,auth_session_id,challenge_id,factor_id,
    command,expected_version,target_message_id,delivery)
    VALUES(evidence_id,target.id,CASE operation WHEN 'request_verification' THEN 'verification' ELSE operation END,text_value,p_actor,p_handle,p_session,
      p_challenge,p_factor,p_command,target.version,target_mail,CASE WHEN operation='reply' THEN
      CASE WHEN target.verified_at IS NULL THEN 'blocked_verification' ELSE 'queued' END WHEN operation='request_verification' THEN 'queued' ELSE 'not_mail' END);
  IF operation='send' THEN UPDATE app_private.inquiry_messages SET authorized_by=evidence_id,
    authorization_expires_at=observed+interval '60 seconds',delivery='queued' WHERE id=target_mail;
  ELSIF operation='cancel_message' THEN UPDATE app_private.inquiry_messages SET delivery='cancelled',authorized_by=NULL,authorization_expires_at=NULL WHERE id=target_mail;
  END IF;
  UPDATE app_private.inquiries SET version=version+1,
    status=CASE WHEN operation='status' THEN p_command->>'status' ELSE status END,
    handled_at=CASE WHEN operation='status' THEN CASE WHEN p_command->>'status'='handled' THEN observed ELSE NULL END ELSE handled_at END
    WHERE id=target.id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(p_actor,'inquiry.'||operation,target.id,'committed',jsonb_build_object('version',target.version+1,'messageId',evidence_id));
  RETURN jsonb_build_object('state','committed','record',app_private.inquiry_detail(target.id),'messageId',
    CASE WHEN operation IN('reply','request_verification') THEN evidence_id WHEN operation='send' THEN target_mail ELSE NULL END);
END;
$function$;
CREATE FUNCTION app_private.inquiry_delivery_claim(p_message uuid,p_attempt uuid,p_verification_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE mail app_private.inquiry_messages; send_authorization app_private.inquiry_messages; target app_private.inquiries; observed timestamptz;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_delivery');
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  SELECT i.* INTO target FROM app_private.inquiries i JOIN app_private.inquiry_messages m ON m.inquiry_id=i.id WHERE m.id=p_message FOR UPDATE OF i;
  SELECT * INTO mail FROM app_private.inquiry_messages WHERE id=p_message FOR UPDATE;
  SELECT * INTO send_authorization FROM app_private.inquiry_messages WHERE id=mail.authorized_by;
  observed:=pg_catalog.clock_timestamp();
  IF target.id IS NULL OR mail.id IS NULL OR mail.delivery<>'queued' OR mail.attempt_id IS NOT NULL
    OR send_authorization.kind IS DISTINCT FROM 'send' OR send_authorization.target_message_id IS DISTINCT FROM mail.id
    OR mail.authorization_expires_at IS NULL OR mail.authorization_expires_at<=observed
    OR mail.kind='reply' AND target.verified_at IS NULL OR p_attempt IS NULL
    OR mail.kind='verification' AND (target.verified_at IS NOT NULL OR p_verification_digest IS NULL OR p_verification_digest !~ '^[a-f0-9]{64}$') THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry delivery unavailable'; END IF;
  PERFORM app_private.require_inquiry_actor(send_authorization.handle_digest,send_authorization.actor_id,send_authorization.auth_session_id,true);
  UPDATE app_private.inquiry_messages SET delivery='attempted_unknown',attempt_id=p_attempt,attempted_at=observed,
    verification_digest=CASE WHEN mail.kind='verification' THEN p_verification_digest ELSE NULL END,
    verification_expires_at=CASE WHEN mail.kind='verification' THEN observed+interval '24 hours' ELSE NULL END WHERE id=mail.id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(send_authorization.actor_id,'inquiry.delivery_claim',target.id,'committed',jsonb_build_object('messageId',mail.id,'attemptId',p_attempt));
  RETURN jsonb_build_object('state','claimed','id',mail.id,'attemptId',p_attempt,'kind',mail.kind,'email',target.email,'text',mail.text);
END;
$function$;
CREATE FUNCTION app_private.inquiry_delivery_evidence(p_message uuid,p_attempt uuid,p_provider uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE mail app_private.inquiry_messages;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_delivery');
  SELECT * INTO mail FROM app_private.inquiry_messages WHERE id=p_message FOR UPDATE;
  IF mail.id IS NULL OR mail.attempt_id IS DISTINCT FROM p_attempt OR mail.delivery<>'attempted_unknown' OR p_provider IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry delivery evidence unavailable'; END IF;
  UPDATE app_private.inquiry_messages SET delivery='provider_accepted',provider_id=p_provider WHERE id=mail.id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,safe_details)
    VALUES(mail.actor_id,'inquiry.provider_accepted',mail.inquiry_id,'committed',jsonb_build_object('messageId',mail.id,'attemptId',p_attempt));
  RETURN jsonb_build_object('state','provider_accepted','id',mail.id);
END;
$function$;
CREATE FUNCTION app_private.inquiry_confirm(p_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE mail app_private.inquiry_messages; target uuid;
BEGIN
  PERFORM app_private.require_inquiry_role('stratum_inquiry_intake');
  IF p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid contact confirmation'; END IF;
  SELECT inquiry_id INTO target FROM app_private.inquiry_messages WHERE verification_digest=p_digest;
  PERFORM 1 FROM app_private.inquiries WHERE id=target FOR UPDATE;
  SELECT * INTO mail FROM app_private.inquiry_messages WHERE verification_digest=p_digest FOR UPDATE;
  IF mail.id IS NULL OR mail.kind<>'verification' OR mail.delivery NOT IN('provider_accepted','attempted_unknown')
    OR mail.verification_consumed_at IS NOT NULL OR mail.verification_expires_at IS NULL OR mail.verification_expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Contact confirmation unavailable'; END IF;
  UPDATE app_private.inquiry_messages SET verification_consumed_at=clock_timestamp() WHERE id=mail.id;
  UPDATE app_private.inquiries SET verified_at=clock_timestamp(),version=version+1 WHERE id=mail.inquiry_id AND version<2147483645;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Inquiry version conflict'; END IF;
  UPDATE app_private.inquiry_messages SET delivery='queued' WHERE inquiry_id=mail.inquiry_id AND kind='reply' AND delivery='blocked_verification';
  INSERT INTO app_private.audit_events(operation,target_id,outcome) VALUES('inquiry.contact_confirmed',mail.inquiry_id,'committed');
  RETURN jsonb_build_object('state','confirmed');
END;
$function$;
CREATE FUNCTION app_private.guard_inquiry_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  IF TG_OP IN('DELETE','TRUNCATE') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry history is protected'; END IF;
  IF TG_TABLE_NAME='inquiries' THEN
    IF (to_jsonb(NEW)-ARRAY['status','version','verified_at','handled_at']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['status','version','verified_at','handled_at']) OR NEW.version<>OLD.version+1
       OR OLD.verified_at IS NOT NULL AND NEW.verified_at IS DISTINCT FROM OLD.verified_at THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry original is immutable'; END IF;
  ELSE
    IF (to_jsonb(NEW)-ARRAY['delivery','authorized_by','authorization_expires_at','attempt_id','attempted_at','provider_id',
      'verification_digest','verification_expires_at','verification_consumed_at']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['delivery','authorized_by','authorization_expires_at','attempt_id','attempted_at','provider_id',
      'verification_digest','verification_expires_at','verification_consumed_at'])
      OR OLD.attempt_id IS NOT NULL AND NEW.attempt_id IS DISTINCT FROM OLD.attempt_id
      OR OLD.verification_consumed_at IS NOT NULL AND NEW.verification_consumed_at IS DISTINCT FROM OLD.verification_consumed_at THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry message evidence is immutable'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER inquiry_original_guard BEFORE UPDATE OR DELETE ON app_private.inquiries FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_evidence();
CREATE TRIGGER inquiry_original_no_truncate BEFORE TRUNCATE ON app_private.inquiries FOR EACH STATEMENT EXECUTE FUNCTION app_private.guard_inquiry_evidence();
CREATE TRIGGER inquiry_message_guard BEFORE UPDATE OR DELETE ON app_private.inquiry_messages FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_evidence();
CREATE TRIGGER inquiry_message_no_truncate BEFORE TRUNCATE ON app_private.inquiry_messages FOR EACH STATEMENT EXECUTE FUNCTION app_private.guard_inquiry_evidence();
CREATE FUNCTION app_private.guard_inquiry_challenge_replay()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  IF EXISTS(SELECT 1 FROM app_private.inquiry_messages WHERE challenge_id=NEW.challenge_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Inquiry verification already consumed'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER staff_inquiry_replay BEFORE INSERT ON app_private.staff_mfa_verifications FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_challenge_replay();
CREATE TRIGGER media_inquiry_replay BEFORE INSERT ON app_private.media_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_challenge_replay();
CREATE TRIGGER profile_inquiry_replay BEFORE INSERT ON app_private.profile_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_challenge_replay();
CREATE TRIGGER plan_inquiry_replay BEFORE INSERT ON app_private.plan_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_challenge_replay();
CREATE TRIGGER legal_inquiry_replay BEFORE INSERT ON app_private.legal_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_challenge_replay();
CREATE TRIGGER policy_inquiry_replay BEFORE INSERT ON app_private.policy_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_challenge_replay();
CREATE TRIGGER faq_inquiry_replay BEFORE INSERT ON app_private.faq_mfa_uses FOR EACH ROW EXECUTE FUNCTION app_private.guard_inquiry_challenge_replay();
REVOKE ALL ON FUNCTION app_private.require_inquiry_role(text),app_private.require_inquiry_actor(text,uuid,uuid,boolean),
  app_private.inquiry_submit(jsonb),app_private.inquiry_summary(uuid),app_private.inquiry_detail(uuid),
  app_private.inquiry_read(text,uuid,uuid,jsonb),app_private.inquiry_change(text,uuid,uuid,jsonb,uuid,uuid),
  app_private.inquiry_delivery_claim(uuid,uuid,text),app_private.inquiry_delivery_evidence(uuid,uuid,uuid),
  app_private.inquiry_confirm(text),app_private.guard_inquiry_evidence(),app_private.guard_inquiry_challenge_replay()
FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal,stratum_policies,stratum_faq,
  stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
