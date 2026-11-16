-- Admin-managed single live-showcase layout after0059; forward source only, not installed.
-- Extends the existing portfolio validator in place. Existing authority, review, history and publication apply.
-- No table, role, grant, credential storage or device connection is added. Review before operator installation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Preserve the validator OID, prior checks, retained history and private review requirements.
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
  IF d ? 'dashboard' THEN
    IF p_portal<>'portfolio' OR c->>'slug'<>'live-demo' OR d ? 'simulation' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Dashboard belongs to the single live demo, separate from simulations'; END IF;
    refs:=d->'dashboard';
    IF jsonb_typeof(refs) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Dashboard object required'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(refs))<>2 OR NOT(refs ?& ARRAY['buckets','widgets'])
      OR jsonb_typeof(refs->'buckets') IS DISTINCT FROM 'array' OR jsonb_typeof(refs->'widgets') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed dashboard arrays required'; END IF;
    IF jsonb_array_length(refs->'buckets') NOT BETWEEN 1 AND 4 OR jsonb_array_length(refs->'widgets') NOT BETWEEN 1 AND 12 THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Dashboard exceeds showcase bounds'; END IF;
    FOR entry IN SELECT item FROM jsonb_array_elements(refs->'buckets') AS items(item) LOOP
      IF jsonb_typeof(entry) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bucket object required'; END IF;
      IF (SELECT count(*) FROM jsonb_object_keys(entry))<>2 OR NOT(entry ?& ARRAY['key','label'])
        OR jsonb_typeof(entry->'key') IS DISTINCT FROM 'string' OR entry->>'key' !~ '^[a-z][a-z0-9_]{0,31}$'
        OR jsonb_typeof(entry->'label') IS DISTINCT FROM 'string' OR length(entry->>'label') NOT BETWEEN 1 AND 60
        OR entry->>'label'<>btrim(entry->>'label') OR entry->>'label' ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Bounded bucket key and label required'; END IF;
    END LOOP;
    IF (SELECT count(DISTINCT item->>'key') FROM jsonb_array_elements(refs->'buckets') AS items(item))<>jsonb_array_length(refs->'buckets') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unique bucket keys required'; END IF;
    FOR entry IN SELECT item FROM jsonb_array_elements(refs->'widgets') AS items(item) LOOP
      IF jsonb_typeof(entry) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Widget object required'; END IF;
      IF (SELECT count(*) FROM jsonb_object_keys(entry))<>8 OR NOT(entry ?& ARRAY['key','label','bucket','metric','display','unit','minimum','maximum']) THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Fixed widget fields required'; END IF;
      FOREACH name IN ARRAY ARRAY['key','bucket','metric'] LOOP
        IF jsonb_typeof(entry->name) IS DISTINCT FROM 'string' OR entry->>name !~ '^[a-z][a-z0-9_]{0,31}$' THEN
          RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical widget binding required'; END IF;
      END LOOP;
      IF jsonb_typeof(entry->'label') IS DISTINCT FROM 'string' OR length(entry->>'label') NOT BETWEEN 1 AND 60
        OR entry->>'label'<>btrim(entry->>'label') OR entry->>'label' ~ '[[:cntrl:]]'
        OR jsonb_typeof(entry->'unit') IS DISTINCT FROM 'string' OR length(entry->>'unit')>12
        OR entry->>'unit'<>btrim(entry->>'unit') OR entry->>'unit' ~ '[[:cntrl:]]'
        OR jsonb_typeof(entry->'display') IS DISTINCT FROM 'string' OR entry->>'display' NOT IN('value','gauge','status')
        OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(refs->'buckets') AS b(item) WHERE item->>'key'=entry->>'bucket') THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed widget labels, units and existing bucket required'; END IF;
      IF entry->>'display'='gauge' THEN
        IF jsonb_typeof(entry->'minimum') IS DISTINCT FROM 'number' OR jsonb_typeof(entry->'maximum') IS DISTINCT FROM 'number' THEN
          RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Numeric gauge bounds required'; END IF;
        IF (entry->>'minimum')::numeric < -1000000000 OR (entry->>'maximum')::numeric > 1000000000
          OR (entry->>'minimum')::numeric >= (entry->>'maximum')::numeric THEN
          RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Increasing bounded gauge range required'; END IF;
      ELSIF entry->'minimum'<>'null'::jsonb OR entry->'maximum'<>'null'::jsonb
        OR entry->>'display'='status' AND entry->>'unit'<>'' THEN
        RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Non-gauge bounds must be null and status unit empty';
      END IF;
    END LOOP;
    IF (SELECT count(DISTINCT item->>'key') FROM jsonb_array_elements(refs->'widgets') AS items(item))<>jsonb_array_length(refs->'widgets')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(refs->'widgets') a, jsonb_array_elements(refs->'widgets') b
        WHERE a->>'bucket'=b->>'bucket' AND a->>'metric'=b->>'metric'
          AND ((a->>'display'='status') IS DISTINCT FROM (b->>'display'='status') OR a->>'unit'<>b->>'unit')) THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Unique widgets and consistent metric types and units required'; END IF;
    d:=d-'dashboard';
  END IF;
  IF d ? 'simulation' THEN
    IF p_portal NOT IN('services','courses','portfolio') THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Simulation requires a service, course or portfolio record'; END IF;
    refs:=d->'simulation';
    IF jsonb_typeof(refs) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Reviewed simulation object required'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(refs))<>2 OR NOT(refs ?& ARRAY['projectUrl','limitations'])
      OR jsonb_typeof(refs->'projectUrl') IS DISTINCT FROM 'string' OR length(refs->>'projectUrl')>60
      OR refs->>'projectUrl' !~ '^https://wokwi\.com/projects/[1-9][0-9]{0,23}$'
      OR refs->>'projectUrl'<>btrim(refs->>'projectUrl') OR refs->>'projectUrl' ~ '[[:cntrl:]]'
      OR jsonb_typeof(refs->'limitations') IS DISTINCT FROM 'string' OR length(refs->>'limitations') NOT BETWEEN 1 AND 800
      OR refs->>'limitations'<>btrim(refs->>'limitations') OR refs->>'limitations' ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Canonical public Wokwi project and plain limitations required'; END IF;
    -- Only the local validation view loses this key; retained/publication payloads keep the reviewed reference.
    d:=d-'simulation';
  END IF;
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

REVOKE ALL ON FUNCTION app_private.validate_content_payload(text,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_content,stratum_media;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
