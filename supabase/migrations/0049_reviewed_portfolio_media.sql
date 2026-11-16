-- Forward0049 after0048/0073. Reviewed portfolio/media correspondence; authored 2026-11-12, NOT RUN.
-- Reuse media/content/history and the existing cache queue. Preserve old payloads and callable grants.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Independent public record identity, never the private selector or an Auth identity.
ALTER TABLE app_private.media_records ADD COLUMN public_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE app_private.media_records ADD CONSTRAINT media_public_id_unique UNIQUE(public_id);
ALTER TABLE app_private.media_records ADD CONSTRAINT media_public_id_independent CHECK(public_id<>id);
CREATE FUNCTION app_private.guard_media_public_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF TG_OP='DELETE' OR current_setting('role') IS DISTINCT FROM 'stratum_media'
    OR session_user=current_user OR NOT pg_has_role(session_user,'stratum_media','MEMBER')
    OR TG_OP='UPDATE' AND (NEW.id<>OLD.id OR NEW.public_id<>OLD.public_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Retained independent media identity required'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER media_public_identity BEFORE INSERT OR UPDATE OR DELETE ON app_private.media_records
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_media_public_identity();
CREATE TRIGGER media_identity_no_truncate BEFORE TRUNCATE ON app_private.media_records
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.media_preserve_history();

-- Preserve the projection OID: existing SQL callers receive the added exact publication metadata.
CREATE OR REPLACE FUNCTION app_private.media_projection(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT jsonb_build_object('id',r.id,'publicId',r.public_id,'portal',r.portal,'version',r.version,
    'state',r.state,'record',r.payload,'published',p.record_id IS NOT NULL,
    'publication',CASE WHEN p.record_id IS NULL THEN NULL ELSE jsonb_build_object('version',p.version,'destination',p.destination) END)
  FROM app_private.media_records r LEFT JOIN app_private.media_publications p ON p.record_id=r.id WHERE r.id=p_id;
$function$;
CREATE OR REPLACE FUNCTION public.read_published_media(p_destination text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb;
BEGIN
  IF p_destination IS NULL OR p_destination NOT IN('home.showcase','studio.media','academy.media','portfolio.media') THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid public media destination'; END IF;
  -- Invalid retained correspondence is an unavailable feed, never silently an empty publication.
  IF EXISTS(SELECT 1 FROM app_private.media_publications p JOIN app_private.media_records r ON r.id=p.record_id
    WHERE p.destination=p_destination AND (p.portal<>r.portal OR p.destination IS DISTINCT FROM p.payload->>'destination'
      OR NOT EXISTS(SELECT 1 FROM app_private.media_versions v WHERE v.record_id=p.record_id AND v.version=p.version
        AND v.state='published' AND v.payload=p.payload))) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Published media correspondence unavailable'; END IF;
  IF (SELECT count(*) FROM app_private.media_publications WHERE destination=p_destination)>600 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Published media count exceeds bound'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('publicId',r.public_id,'version',p.version,
    'portal',p.portal,'title',p.payload->>'title','description',p.payload->>'description',
    'alt',p.payload->>'alt','url',p.payload->>'url','position',(p.payload->>'position')::integer)
    ORDER BY (p.payload->>'position')::integer,r.public_id),'[]'::jsonb) INTO reply
    FROM app_private.media_publications p JOIN app_private.media_records r ON r.id=p.record_id WHERE p.destination=p_destination;
  IF octet_length(reply::text)>4000000 THEN RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Published media bytes exceed bound'; END IF;
  RETURN reply;
END;
$function$;

-- Preserve the validator OID and every original strict field/portal check.
-- Absent mediaReferences means no selected media in retained pre0049 content; history is not rewritten.
CREATE OR REPLACE FUNCTION app_private.validate_content_payload(p_portal text,p_payload jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE c jsonb; d jsonb; name text; value text; limit_value integer; expected_keys text[]; entry jsonb; refs jsonb;
BEGIN
  IF p_payload IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>30000
    OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>2 OR NOT(p_payload ?& ARRAY['content','reviewReference'])
    OR jsonb_typeof(p_payload->'reviewReference') IS DISTINCT FROM 'string'
    OR length(p_payload->>'reviewReference') NOT BETWEEN 1 AND 200 OR p_payload->>'reviewReference'<>btrim(p_payload->>'reviewReference')
    OR p_payload->>'reviewReference' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed content required'; END IF;
  c:=p_payload->'content'; d:=c->'details';
  IF jsonb_typeof(c) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(c))<>7
    OR NOT(c ?& ARRAY['portal','slug','title','summary','body','position','details']) OR c->>'portal' IS DISTINCT FROM p_portal
    OR jsonb_typeof(c->'portal') IS DISTINCT FROM 'string' OR p_portal NOT IN('copy','links','services','courses','portfolio','testimonials')
    OR jsonb_typeof(c->'slug') IS DISTINCT FROM 'string' OR length(c->>'slug')>80 OR c->>'slug' !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
    OR jsonb_typeof(c->'position') IS DISTINCT FROM 'number' OR c->>'position' !~ '^(0|[1-9][0-9]{0,2})$'
    OR jsonb_typeof(d) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed content fields required'; END IF;
  FOREACH name IN ARRAY ARRAY['title','summary','body'] LOOP
    value:=c->>name; limit_value:=CASE name WHEN 'title' THEN 160 WHEN 'summary' THEN 400 ELSE 4000 END;
    IF jsonb_typeof(c->name) IS DISTINCT FROM 'string' OR length(value) NOT BETWEEN 1 AND limit_value OR value<>btrim(value)
      OR (name<>'body' AND value ~ '[[:cntrl:]]') OR (name='body' AND replace(replace(value,chr(10),''),chr(9),'') ~ '[[:cntrl:]]') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded plain content text required'; END IF;
  END LOOP;
  IF p_portal='portfolio' AND d ? 'mediaReferences' THEN
    refs:=d->'mediaReferences';
    IF jsonb_typeof(refs) IS DISTINCT FROM 'array' OR jsonb_array_length(refs)>8 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='At most eight exact media references required'; END IF;
    FOR entry IN SELECT item FROM jsonb_array_elements(refs) item LOOP
      IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(entry))<>2
        OR NOT(entry ?& ARRAY['publicId','version']) OR jsonb_typeof(entry->'publicId') IS DISTINCT FROM 'string'
        OR entry->>'publicId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
        OR jsonb_typeof(entry->'version') IS DISTINCT FROM 'number' OR entry->>'version' !~ '^[1-9][0-9]{0,9}$'
        OR (entry->>'version')::bigint>2147483646 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact public media snapshot required'; END IF;
    END LOOP;
    IF (SELECT count(*) FROM jsonb_array_elements(refs))<>(SELECT count(DISTINCT item->>'publicId') FROM jsonb_array_elements(refs) item) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unique media records required'; END IF;
    d:=d-'mediaReferences';
  END IF;
  expected_keys:=CASE p_portal WHEN 'copy' THEN ARRAY['key'] WHEN 'links' THEN ARRAY['purpose','url']
    WHEN 'services' THEN ARRAY['audience','whoFor','outcomes','action'] WHEN 'courses' THEN ARRAY['ageMin','ageMax','skill','mode','kitPolicy','outcomes']
    WHEN 'portfolio' THEN ARRAY['tags','limitations'] ELSE ARRAY['attribution','audience'] END;
  IF (SELECT count(*) FROM jsonb_object_keys(d))<>cardinality(expected_keys) OR NOT(d ?& expected_keys) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact portal detail inventory required'; END IF;
  IF p_portal='copy' AND (jsonb_typeof(d->'key') IS DISTINCT FROM 'string' OR d->>'key' NOT IN('home.hero','studio.intro','academy.intro')
      OR c->>'slug'<>replace(d->>'key','.','-'))
    OR p_portal='links' AND (jsonb_typeof(d->'purpose') IS DISTINCT FROM 'string' OR jsonb_typeof(d->'url') IS DISTINCT FROM 'string'
      OR length(d->>'url')>300 OR c->>'slug'<>d->>'purpose' OR NOT(
        d->>'purpose' IN('academy-book','workshop-book') AND d->>'url' ~ '^https://cal\.com/[a-zA-Z0-9_-]{1,80}/[a-zA-Z0-9_-]{1,80}$'
        OR d->>'purpose'='linkedin' AND d->>'url' ~ '^https://www\.linkedin\.com/company/[a-zA-Z0-9_-]{1,100}/$'
        OR d->>'purpose'='youtube' AND d->>'url' ~ '^https://www\.youtube\.com/(@[a-zA-Z0-9_.-]{1,100}|channel/UC[a-zA-Z0-9_-]{22})$')) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed reviewed copy/link destination required'; END IF;
  IF p_portal IN('services','testimonials') AND (jsonb_typeof(d->'audience') IS DISTINCT FROM 'string'
      OR d->>'audience' NOT IN('studio','academy') AND NOT(p_portal='testimonials' AND d->>'audience'='general'))
    OR p_portal='services' AND (jsonb_typeof(d->'action') IS DISTINCT FROM 'string' OR d->>'action' NOT IN('question','project','academy','workshop')) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed audience/action required'; END IF;
  IF p_portal='courses' THEN
    FOREACH name IN ARRAY ARRAY['ageMin','ageMax'] LOOP
      IF jsonb_typeof(d->name) IS DISTINCT FROM 'number' OR d->>name !~ '^(0|[1-9][0-9]{0,2})$' OR (d->>name)::integer>120 THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded age guidance required'; END IF;
    END LOOP;
    IF (d->>'ageMin')::integer>(d->>'ageMax')::integer OR jsonb_typeof(d->'skill') IS DISTINCT FROM 'string'
      OR d->>'skill' NOT IN('beginner','intermediate','advanced') OR jsonb_typeof(d->'mode') IS DISTINCT FROM 'string'
      OR d->>'mode' NOT IN('online','in_person','hybrid') OR jsonb_typeof(d->'kitPolicy') IS DISTINCT FROM 'string'
      OR d->>'kitPolicy' NOT IN('bring_own','separately_paid_sourcing') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed course guidance/kit policy required'; END IF;
  END IF;
  IF p_portal IN('services','courses','portfolio') THEN
    name:=CASE WHEN p_portal='portfolio' THEN 'tags' ELSE 'outcomes' END;
    IF jsonb_typeof(d->name) IS DISTINCT FROM 'array' OR jsonb_array_length(d->name)>12
      OR p_portal<>'portfolio' AND jsonb_array_length(d->name)<1 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded text list required'; END IF;
    FOR entry IN SELECT item FROM jsonb_array_elements(d->name) item LOOP
      value:=entry #>> '{}';
      IF jsonb_typeof(entry) IS DISTINCT FROM 'string' OR length(value) NOT BETWEEN 1 AND 240 OR value<>btrim(value) OR value ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Plain text list required'; END IF;
    END LOOP;
    IF (SELECT count(*) FROM jsonb_array_elements(d->name))<>(SELECT count(DISTINCT item) FROM jsonb_array_elements(d->name) item) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unique list items required'; END IF;
  END IF;
  IF p_portal IN('services','portfolio','testimonials') THEN
    name:=CASE p_portal WHEN 'services' THEN 'whoFor' WHEN 'portfolio' THEN 'limitations' ELSE 'attribution' END;
    value:=d->>name; limit_value:=CASE p_portal WHEN 'services' THEN 400 WHEN 'portfolio' THEN 800 ELSE 160 END;
    IF jsonb_typeof(d->name) IS DISTINCT FROM 'string' OR length(value) NOT BETWEEN 1 AND limit_value OR value<>btrim(value) OR value ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed bounded detail text required'; END IF;
  END IF;
END;
$function$;
-- Require exact current portfolio media at approval/publication, under the shared domain lock.
-- Draft/revert can retain stale references; withdrawal must remain possible after media withdrawal.
CREATE FUNCTION app_private.guard_portfolio_media_selection()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE entry jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  IF NEW.portal<>'portfolio' THEN RETURN NEW; END IF;
  PERFORM app_private.validate_content_payload(NEW.portal,NEW.payload);
  IF TG_TABLE_NAME='content_records' THEN
    IF NEW.state NOT IN('approved','published') THEN RETURN NEW; END IF;
  END IF;
  FOR entry IN SELECT item FROM jsonb_array_elements(coalesce(NEW.payload->'content'->'details'->'mediaReferences','[]'::jsonb)) item LOOP
    IF NOT EXISTS(SELECT 1 FROM app_private.media_records r JOIN app_private.media_publications p ON p.record_id=r.id
      JOIN app_private.media_versions v ON v.record_id=p.record_id AND v.version=p.version AND v.state='published' AND v.payload=p.payload
      WHERE r.public_id=(entry->>'publicId')::uuid AND p.version=(entry->>'version')::integer
        AND p.destination='portfolio.media' AND p.destination=p.payload->>'destination' AND p.portal=r.portal) THEN
      RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='Exact current reviewed portfolio media required'; END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER portfolio_media_selection BEFORE INSERT OR UPDATE ON app_private.content_records
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_portfolio_media_selection();
CREATE TRIGGER portfolio_publication_media_selection BEFORE INSERT OR UPDATE ON app_private.content_publications
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_portfolio_media_selection();

-- Media's existing settings invalidation stays. Add only the fixed portfolio detail dependency.
CREATE FUNCTION app_private.enqueue_portfolio_media_cache()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE prior jsonb; resulting jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(1937011316,1);
  prior:=CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  resulting:=CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  IF coalesce(prior->>'destination','')<>'portfolio.media' AND coalesce(resulting->>'destination','')<>'portfolio.media'
    OR TG_OP='UPDATE' AND prior=resulting THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM app_private.public_cache_invalidations WHERE state NOT IN('invalidation_requested','exhausted'))>=10000 THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Pending invalidation capacity reached'; END IF;
  INSERT INTO app_private.public_cache_invalidations(tags,source_digest,created_at) VALUES(ARRAY['portfolio']::text[],
    encode(sha256(convert_to(jsonb_build_object('table','media_publications','dependency','portfolio','operation',TG_OP,
      'transaction',txid_current(),'before',prior,'after',resulting)::text,'UTF8')),'hex'),clock_timestamp());
  RETURN NULL;
END;
$function$;
CREATE TRIGGER portfolio_media_cache AFTER INSERT OR UPDATE OR DELETE ON app_private.media_publications
  FOR EACH ROW EXECUTE FUNCTION app_private.enqueue_portfolio_media_cache();

-- No new runtime callable inventory or table access; existing private/public entrypoint grants survive replacement.
REVOKE ALL ON FUNCTION app_private.guard_media_public_identity(),
  app_private.validate_content_payload(text,jsonb),app_private.guard_portfolio_media_selection(),app_private.enqueue_portfolio_media_cache()
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_content,stratum_media;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
