-- Durable fixed marketing invalidation: after0035/grants0053 and role0054, then grants0055.
-- Authored 2026-11-10; NOT RUN. Enqueue is atomic with publication; network/visitor refresh never is.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TABLE app_private.public_cache_invalidations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tags text[] NOT NULL CHECK(tags=ARRAY['faqs']::text[] OR tags=ARRAY['plans']::text[] OR tags=ARRAY['settings']::text[] OR tags=ARRAY['team']::text[]),
  source_digest text NOT NULL UNIQUE CHECK(source_digest ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL CHECK(isfinite(created_at)),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN('pending','attempting','unknown','invalidation_requested','exhausted')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 10),
  attempt_id uuid UNIQUE, claimed_at timestamptz, retry_at timestamptz,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(evidence)='array' AND jsonb_array_length(evidence)<=10 AND octet_length(evidence::text)<=8192),
  CHECK((attempts=0 AND attempt_id IS NULL AND claimed_at IS NULL AND retry_at IS NULL AND state='pending' AND evidence='[]'::jsonb)
    OR (attempts>0 AND attempt_id IS NOT NULL AND claimed_at IS NOT NULL AND isfinite(claimed_at) AND claimed_at>=created_at
      AND (state='attempting' AND retry_at IS NULL AND jsonb_array_length(evidence)=attempts-1
        OR state IN('unknown','invalidation_requested','exhausted') AND jsonb_array_length(evidence)=attempts
          AND (state='unknown' AND attempts<10 AND retry_at IS NOT NULL AND isfinite(retry_at) AND retry_at>=claimed_at
            OR state='invalidation_requested' AND retry_at IS NULL
            OR state='exhausted' AND attempts=10 AND retry_at IS NULL))))
);
ALTER TABLE app_private.public_cache_invalidations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.public_cache_invalidations FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_cache_delivery;
CREATE INDEX public_cache_due ON app_private.public_cache_invalidations(state,retry_at,created_at,id);
-- One retained row contains bounded immutable-prefix attempt evidence. No content, key, actor or secret is sent.
CREATE FUNCTION app_private.guard_cache_invalidation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE entry jsonb;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invalidation evidence retained'; END IF;
  IF NEW.created_at>clock_timestamp() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Invalidation clock unavailable'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'pending' OR NEW.attempts<>0 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Pending invalidation required'; END IF;
  ELSE
    IF current_setting('role') IS DISTINCT FROM 'stratum_cache_delivery' OR NEW.id<>OLD.id OR NEW.tags<>OLD.tags
      OR NEW.source_digest<>OLD.source_digest OR NEW.created_at<>OLD.created_at OR OLD.state IN('invalidation_requested','exhausted')
      OR NEW.attempts NOT BETWEEN OLD.attempts AND OLD.attempts+1
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(OLD.evidence) WITH ORDINALITY e(value,position)
        WHERE NEW.evidence->(e.position::integer-1) IS DISTINCT FROM e.value) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained invalidation prefix/identity required'; END IF;
    IF NEW.state='attempting' THEN
      IF OLD.state NOT IN('pending','unknown') OR NEW.attempts<>OLD.attempts+1 OR NEW.attempt_id=OLD.attempt_id
        OR NEW.evidence<>OLD.evidence OR NEW.claimed_at<COALESCE(OLD.claimed_at,OLD.created_at)
        OR OLD.state='unknown' AND (OLD.retry_at>clock_timestamp()
          OR NEW.claimed_at<(OLD.evidence->(jsonb_array_length(OLD.evidence)-1)->>'recordedAt')::timestamptz) THEN
        RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact due invalidation claim required'; END IF;
    ELSIF OLD.state<>'attempting' OR NEW.attempts<>OLD.attempts OR NEW.attempt_id<>OLD.attempt_id OR NEW.claimed_at<>OLD.claimed_at
      OR jsonb_array_length(NEW.evidence)<>jsonb_array_length(OLD.evidence)+1 THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Exact invalidation evidence transition required'; END IF;
  END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(NEW.evidence) LOOP
    IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(entry))<>3
      OR NOT(entry ?& ARRAY['attemptId','outcome','recordedAt']) OR jsonb_typeof(entry->'attemptId') IS DISTINCT FROM 'string'
      OR entry->>'attemptId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
      OR jsonb_typeof(entry->'outcome') IS DISTINCT FROM 'string' OR entry->>'outcome' NOT IN('unknown','invalidation_requested') OR jsonb_typeof(entry->'recordedAt') IS DISTINCT FROM 'string'
      OR NOT isfinite((entry->>'recordedAt')::timestamptz) OR NEW.state<>'attempting'
        AND (entry->>'recordedAt')::timestamptz<NEW.claimed_at AND entry=NEW.evidence->(jsonb_array_length(NEW.evidence)-1)
      OR (entry->>'recordedAt')::timestamptz>clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Sanitized invalidation evidence required'; END IF;
  END LOOP;
  IF NEW.state IN('unknown','invalidation_requested','exhausted') AND
    ((NEW.evidence->(jsonb_array_length(NEW.evidence)-1)->>'attemptId') IS DISTINCT FROM NEW.attempt_id::text
      OR (NEW.evidence->(jsonb_array_length(NEW.evidence)-1)->>'outcome') IS DISTINCT FROM
        CASE WHEN NEW.state='invalidation_requested' THEN 'invalidation_requested' ELSE 'unknown' END
      OR NEW.state='unknown' AND NEW.retry_at<(NEW.evidence->(jsonb_array_length(NEW.evidence)-1)->>'recordedAt')::timestamptz) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Final same-attempt invalidation evidence required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER cache_invalidation_retained BEFORE INSERT OR UPDATE OR DELETE ON app_private.public_cache_invalidations
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_cache_invalidation();
CREATE TRIGGER cache_invalidation_no_truncate BEFORE TRUNCATE ON app_private.public_cache_invalidations
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.legal_history_guard();
-- Fixed trigger destinations only. No user-supplied table, tags, URL or public operation is accepted.
CREATE FUNCTION app_private.enqueue_public_cache_invalidation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE tag_value text; digest_value text; prior jsonb; next_value jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  prior:=CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  next_value:=CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  IF TG_OP='UPDATE' AND prior=next_value THEN RETURN NULL; END IF;
  CASE TG_TABLE_NAME
    WHEN 'faq_publications' THEN tag_value:='faqs';
    WHEN 'plan_publications' THEN tag_value:='plans';
    WHEN 'media_publications' THEN tag_value:='settings';
    WHEN 'site_settings_publications' THEN tag_value:='settings';
    WHEN 'profile_publications' THEN tag_value:='team';
    WHEN 'profiles' THEN
      IF TG_OP<>'UPDATE' OR NOT EXISTS(SELECT 1 FROM app_private.profile_publications WHERE public_id=OLD.public_profile_id)
        OR (NEW.version=OLD.version AND NEW.is_active=OLD.is_active AND NEW.show_on_team_page=OLD.show_on_team_page) THEN RETURN NULL; END IF;
      tag_value:='team';
    ELSE RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Fixed publication source required';
  END CASE;
  -- Roll back publication rather than silently lose invalidation work when the bounded unresolved queue is full.
  IF (SELECT count(*) FROM app_private.public_cache_invalidations WHERE state NOT IN('invalidation_requested','exhausted'))>=10000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Pending invalidation capacity reached'; END IF;
  digest_value:=encode(sha256(convert_to(jsonb_build_object('table',TG_TABLE_NAME,'operation',TG_OP,'transaction',txid_current(),
    'before',prior,'after',next_value)::text,'UTF8')),'hex');
  INSERT INTO app_private.public_cache_invalidations(tags,source_digest,created_at) VALUES(ARRAY[tag_value],digest_value,clock_timestamp());
  RETURN NULL;
END;
$function$;
CREATE TRIGGER faq_cache_enqueue AFTER INSERT OR UPDATE OR DELETE ON app_private.faq_publications FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_public_cache_invalidation();
CREATE TRIGGER plan_cache_enqueue AFTER INSERT OR UPDATE OR DELETE ON app_private.plan_publications FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_public_cache_invalidation();
CREATE TRIGGER media_cache_enqueue AFTER INSERT OR UPDATE OR DELETE ON app_private.media_publications FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_public_cache_invalidation();
CREATE TRIGGER settings_cache_enqueue AFTER INSERT OR UPDATE OR DELETE ON app_private.site_settings_publications FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_public_cache_invalidation();
CREATE TRIGGER profile_cache_enqueue AFTER INSERT OR UPDATE OR DELETE ON app_private.profile_publications FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_public_cache_invalidation();
CREATE TRIGGER profile_visibility_cache_enqueue AFTER UPDATE ON app_private.profiles FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_public_cache_invalidation();
CREATE FUNCTION app_private.require_cache_delivery_runtime()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF current_setting('role') IS DISTINCT FROM 'stratum_cache_delivery' OR session_user=current_user
    OR NOT pg_has_role(session_user,'stratum_cache_delivery','MEMBER') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cache delivery capability required'; END IF;
  PERFORM pg_advisory_xact_lock(1937011316,1);
END;
$function$;
-- Explicit invocation claims one oldest due item; expired leases become unknown, never claimed-success.
-- Cache invalidation alone is safe to repeat. Native due time and ten-attempt ceiling bound each event.
CREATE FUNCTION app_private.cache_delivery_claim(p_attempt uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.public_cache_invalidations; observed timestamptz; outcome_state text;
BEGIN
  PERFORM app_private.require_cache_delivery_runtime(); observed:=clock_timestamp();
  IF p_attempt IS NULL OR EXISTS(SELECT 1 FROM app_private.public_cache_invalidations WHERE attempt_id=p_attempt
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(evidence) e(value) WHERE e.value->>'attemptId'=p_attempt::text)) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='New cache attempt required'; END IF;
  SELECT * INTO target FROM app_private.public_cache_invalidations
    WHERE state='pending' OR state='unknown' AND retry_at<=observed OR state='attempting' AND claimed_at<=observed-interval '2 minutes'
    ORDER BY created_at,id LIMIT 1 FOR UPDATE;
  IF target.id IS NULL THEN RETURN jsonb_build_object('state','idle'); END IF;
  IF target.created_at>observed OR target.claimed_at>observed THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cache clock unavailable'; END IF;
  IF target.state='attempting' THEN
    outcome_state:=CASE WHEN target.attempts=10 THEN 'exhausted' ELSE 'unknown' END;
    UPDATE app_private.public_cache_invalidations SET state=outcome_state,
      retry_at=CASE WHEN outcome_state='unknown' THEN observed+make_interval(secs=>LEAST(3600,60*(2^(target.attempts-1))::integer)) ELSE NULL END,
      evidence=evidence||jsonb_build_array(jsonb_build_object('attemptId',attempt_id,'outcome','unknown','recordedAt',observed)) WHERE id=target.id;
    RETURN jsonb_build_object('state','lease_unknown','id',target.id,'attemptId',target.attempt_id,'exhausted',outcome_state='exhausted');
  END IF;
  UPDATE app_private.public_cache_invalidations SET state='attempting',attempts=attempts+1,attempt_id=p_attempt,claimed_at=observed,retry_at=NULL WHERE id=target.id;
  RETURN jsonb_build_object('state','claimed','id',target.id,'attemptId',p_attempt,'tags',to_jsonb(target.tags),'attempt',target.attempts+1);
END;
$function$;
-- Exact receipt or unknown only; HTTP errors never imply a refreshed page. Duplicate identical evidence is harmless.
CREATE FUNCTION app_private.cache_delivery_evidence(p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE target app_private.public_cache_invalidations; event_id uuid; attempt_id_value uuid; outcome_value text; observed timestamptz; state_value text;
BEGIN
  PERFORM app_private.require_cache_delivery_runtime();
  IF p_command IS NULL OR jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>1024
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>4 OR NOT(p_command ?& ARRAY['id','attemptId','outcome','tags'])
    OR jsonb_typeof(p_command->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(p_command->'attemptId') IS DISTINCT FROM 'string'
    OR p_command->>'id' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR p_command->>'attemptId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
    OR jsonb_typeof(p_command->'outcome') IS DISTINCT FROM 'string' OR p_command->>'outcome' NOT IN('unknown','invalidation_requested')
    OR jsonb_typeof(p_command->'tags') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact cache evidence required'; END IF;
  event_id:=(p_command->>'id')::uuid; attempt_id_value:=(p_command->>'attemptId')::uuid; outcome_value:=p_command->>'outcome'; observed:=clock_timestamp();
  SELECT * INTO target FROM app_private.public_cache_invalidations WHERE id=event_id FOR UPDATE;
  IF target.id IS NULL OR target.attempt_id<>attempt_id_value OR to_jsonb(target.tags)<>p_command->'tags' OR target.claimed_at>observed THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Same exact cache attempt required'; END IF;
  IF target.state<>'attempting' THEN
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(target.evidence) e(value) WHERE e.value->>'attemptId'=attempt_id_value::text AND e.value->>'outcome'=outcome_value) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cache outcome already settled differently'; END IF;
  ELSE
    IF outcome_value='invalidation_requested' AND target.claimed_at<=observed-interval '2 minutes' THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Cache acknowledgement arrived after lease'; END IF;
    state_value:=CASE WHEN outcome_value='invalidation_requested' THEN 'invalidation_requested' WHEN target.attempts=10 THEN 'exhausted' ELSE 'unknown' END;
    UPDATE app_private.public_cache_invalidations SET state=state_value,
      retry_at=CASE WHEN state_value='unknown' THEN observed+make_interval(secs=>LEAST(3600,60*(2^(target.attempts-1))::integer)) ELSE NULL END,
      evidence=evidence||jsonb_build_array(jsonb_build_object('attemptId',attempt_id_value,'outcome',outcome_value,'recordedAt',observed)) WHERE id=event_id;
  END IF;
  SELECT * INTO target FROM app_private.public_cache_invalidations WHERE id=event_id;
  RETURN jsonb_build_object('state','evidence_recorded','id',target.id,'attemptId',target.attempt_id,'outcome',outcome_value,
    'exhausted',target.state='exhausted','tags',to_jsonb(target.tags));
END;
$function$;
REVOKE ALL ON FUNCTION app_private.guard_cache_invalidation(),app_private.enqueue_public_cache_invalidation(),app_private.require_cache_delivery_runtime(),
  app_private.cache_delivery_claim(uuid),app_private.cache_delivery_evidence(jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_cache_delivery;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
