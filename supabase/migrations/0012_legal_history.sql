-- Published customer legal history only. Authored 2026-11-10, NOT RUN.
-- After legal role0014/migration0011/grants0015; separate public history review/grants required.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE FUNCTION public.read_legal_history(p_kind text,p_before uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE cursor_time timestamptz; items jsonb; next_id uuid; more boolean;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN('terms','privacy') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal kind'; END IF;
  IF p_before IS NOT NULL THEN
    SELECT created_at INTO cursor_time FROM app_private.legal_documents WHERE id=p_before AND audience='customer'
      AND kind=p_kind::app_private.legal_kind AND pg_catalog.isfinite(created_at) AND created_at<=pg_catalog.statement_timestamp()
      AND pg_catalog.isfinite(effective_at) AND effective_at<=pg_catalog.statement_timestamp() AND length(approved_reference)>0;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal cursor'; END IF;
  END IF;
  WITH page AS (
    SELECT id,kind,version,title,effective_at,created_at,retired_at FROM app_private.legal_documents
    WHERE audience='customer' AND kind=p_kind::app_private.legal_kind
      AND pg_catalog.isfinite(created_at) AND created_at<=pg_catalog.statement_timestamp()
      AND pg_catalog.isfinite(effective_at) AND effective_at<=pg_catalog.statement_timestamp() AND length(approved_reference)>0
      AND (p_before IS NULL OR (created_at,id)<(cursor_time,p_before))
    ORDER BY created_at DESC,id DESC LIMIT 50
  ) SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',id,'kind',kind,'version',version,'title',title,
      'effectiveAt',effective_at,'retiredAt',retired_at) ORDER BY created_at DESC,id DESC),'[]'::jsonb)
    INTO items FROM page;
  IF jsonb_array_length(items)=50 THEN
    next_id:=(items->49->>'id')::uuid;
    SELECT EXISTS(SELECT 1 FROM app_private.legal_documents d JOIN app_private.legal_documents c ON c.id=next_id
      WHERE d.audience='customer' AND d.kind=p_kind::app_private.legal_kind AND pg_catalog.isfinite(d.created_at)
        AND d.created_at<=pg_catalog.statement_timestamp() AND pg_catalog.isfinite(d.effective_at)
        AND d.effective_at<=pg_catalog.statement_timestamp() AND length(d.approved_reference)>0
        AND (d.created_at,d.id)<(c.created_at,c.id)) INTO more;
  ELSE more:=false; END IF;
  RETURN pg_catalog.jsonb_build_object('documents',items,'nextCursor',CASE WHEN more THEN next_id ELSE NULL END);
END;
$function$;
CREATE FUNCTION public.read_legal_version(p_kind text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE document jsonb;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN('terms','privacy') OR p_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Invalid legal version'; END IF;
  SELECT pg_catalog.jsonb_build_object('id',id,'kind',kind,'version',version,'title',title,'body',body,'digest',content_digest,
    'effectiveAt',effective_at,'retiredAt',retired_at) INTO document FROM app_private.legal_documents
  WHERE id=p_id AND audience='customer' AND kind=p_kind::app_private.legal_kind
    AND pg_catalog.isfinite(created_at) AND created_at<=pg_catalog.statement_timestamp()
    AND pg_catalog.isfinite(effective_at) AND effective_at<=pg_catalog.statement_timestamp() AND length(approved_reference)>0;
  RETURN document;
END;
$function$;
REVOKE ALL ON FUNCTION public.read_legal_history(text,uuid),public.read_legal_version(text,uuid)
FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_media,stratum_profiles,stratum_plans,stratum_legal;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
