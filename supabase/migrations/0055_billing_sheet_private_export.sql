-- Private billing names/references and complete-filter export after0054. NOT RUN, 2026-11-12.
-- No new table, role, refund execution or provider integration. Original evidence remains immutable.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Current account name is not authenticated provider payer identity. No contacts/card/private reviews.
CREATE FUNCTION app_private.billing_sheet_reporting_source() RETURNS TABLE(
  id uuid, reference text, created_at timestamptz, method text, status text, agreement_minor bigint,
  collection_minor bigint, paid_at timestamptz, collection_source text, refund_minor bigint,
  refunded_at timestamptz, refund_state text, account_name text, collection_reference text,
  collection_recorded_at timestamptz, refund_reference text, refund_recorded_at timestamptz, refund_source text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
  SELECT s.*,c.full_name,
    CASE WHEN a.success IS NOT NULL THEN a.transaction_id::text
      WHEN first_row.payment_id IS NOT NULL THEN first_row.command->>'code'
      WHEN r.decision='confirmed' THEN r.command->>'code' ELSE NULL END,
    CASE WHEN a.success IS NOT NULL THEN a.verified_at
      WHEN first_row.payment_id IS NOT NULL THEN first_row.recorded_at
      WHEN r.decision='confirmed' THEN r.recorded_at ELSE NULL END,
    completed.command->>'refundCode',completed.recorded_at,
    CASE WHEN completed.payment_id IS NOT NULL THEN 'operator_reviewed' ELSE NULL END
  FROM app_private.billing_sheet_source() s JOIN app_private.payments p ON p.id=s.id
  JOIN app_private.customers c ON c.id=p.customer_id AND NOT c.is_test
  LEFT JOIN app_private.paystack_attempts a ON a.payment_id=p.id
  LEFT JOIN app_private.billing_reconciliations r ON r.payment_id=p.id
  LEFT JOIN app_private.billing_resolutions first_row ON first_row.payment_id=p.id AND first_row.version=1
  LEFT JOIN app_private.billing_resolutions completed ON completed.payment_id=p.id AND completed.version=3;
$function$;

ALTER FUNCTION app_private.billing_read(text,uuid,uuid,jsonb) RENAME TO billing_before_export_read;
REVOKE ALL ON FUNCTION app_private.billing_before_export_read(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing;

-- Export records, date-only latest costs and totals share a single statement snapshot.
-- The prior reader independently validates the exact date/filter and bounded payment scope.
CREATE FUNCTION app_private.billing_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb; filters jsonb; starts timestamptz; ends timestamptz;
BEGIN
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
  IF p_command->>'kind' IS DISTINCT FROM 'sheet_export' THEN
    reply:=app_private.billing_before_export_read(p_handle,p_actor,p_session,p_command);
    IF reply->>'state'='sheet' THEN
      WITH details AS MATERIALIZED(SELECT * FROM app_private.billing_sheet_reporting_source()
        WHERE id IN(SELECT (row->>'id')::uuid FROM jsonb_array_elements(reply->'records') row))
      SELECT jsonb_set(reply,'{records}',coalesce(jsonb_agg(row||jsonb_build_object(
        'accountName',d.account_name,'collectionReference',d.collection_reference,
        'collectionRecordedAt',d.collection_recorded_at,'refundReference',d.refund_reference,
        'refundRecordedAt',d.refund_recorded_at,'refundSource',d.refund_source) ORDER BY row->>'id'),'[]'::jsonb))
        INTO reply FROM jsonb_array_elements(reply->'records') row JOIN details d ON d.id=(row->>'id')::uuid;
    END IF;
  ELSE
    IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR octet_length(p_command::text)>1024
      OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>2 OR NOT(p_command ?& ARRAY['kind','filter'])
      OR jsonb_typeof(p_command->'kind') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='Exact complete-filter export required'; END IF;
    filters:=p_command->'filter';
    PERFORM app_private.billing_before_export_read(p_handle,p_actor,p_session,
      jsonb_build_object('kind','sheet','after',NULL,'filter',filters));
    starts:=(filters->>'from')::timestamptz; ends:=(filters->>'to')::timestamptz;
    IF (SELECT count(*) FROM (SELECT id FROM app_private.billing_cost_versions LIMIT 10001) bounded)>10000 THEN
      RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Export cost scope exceeds bounded work'; END IF;
    WITH source AS MATERIALIZED(SELECT * FROM app_private.billing_sheet_reporting_source()),
    matched AS MATERIALIZED(SELECT * FROM source WHERE (filters->>'method' IS NULL OR method=filters->>'method')
      AND (filters->>'status' IS NULL OR status=filters->>'status')
      AND (created_at>=starts AND created_at<ends OR paid_at>=starts AND paid_at<ends OR refunded_at>=starts AND refunded_at<ends)),
    current_costs AS MATERIALIZED(SELECT DISTINCT ON(id) id,version,command->'fields' AS fields,recorded_at
      FROM app_private.billing_cost_versions ORDER BY id,version DESC),
    costs AS MATERIALIZED(SELECT * FROM current_costs WHERE (fields->>'occurredAt')::timestamptz>=starts
      AND (fields->>'occurredAt')::timestamptz<ends),
    totals AS(SELECT count(*) AS count,count(*) FILTER(WHERE collection_minor IS NULL) AS unresolved,
      coalesce(sum(agreement_minor) FILTER(WHERE created_at>=starts AND created_at<ends),0) AS agreements,
      coalesce(sum(collection_minor) FILTER(WHERE paid_at>=starts AND paid_at<ends),0) AS collected,
      coalesce(sum(refund_minor) FILTER(WHERE refunded_at>=starts AND refunded_at<ends),0) AS refunded FROM matched),
    expenses AS(SELECT coalesce(sum((fields->>'amountMinor')::bigint) FILTER(WHERE fields->>'category'='processor_fee'),0) AS fees,
      coalesce(sum((fields->>'amountMinor')::bigint) FILTER(WHERE fields->>'category'<>'processor_fee'),0) AS operating FROM costs)
    SELECT jsonb_build_object('state','sheet_export','filter',filters,'asOf',statement_timestamp(),'snapshot','single_statement',
      'records',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'reference',reference,'createdAt',created_at,
        'method',method,'status',status,'accountName',account_name,'agreementMinor',agreement_minor::text,
        'collectionMinor',collection_minor::text,'paidAt',paid_at,'collectionSource',collection_source,
        'collectionReference',collection_reference,'collectionRecordedAt',collection_recorded_at,
        'refundMinor',refund_minor::text,'refundedAt',refunded_at,'refundState',refund_state,
        'refundReference',refund_reference,'refundRecordedAt',refund_recorded_at,'refundSource',refund_source) ORDER BY id) FROM matched),'[]'::jsonb),
      'costs',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'version',version,'category',fields->>'category',
        'amountMinor',fields->>'amountMinor','paymentReference',fields->'paymentReference',
        'occurredAt',fields->>'occurredAt','recordedAt',recorded_at) ORDER BY id) FROM costs),'[]'::jsonb),
      'summary',jsonb_build_object('matchedRecords',t.count,'unverifiedRecords',t.unresolved,
        'agreementMinor',t.agreements::text,'collectionMinor',t.collected::text,'refundMinor',t.refunded::text,
        'netMinor',(t.collected-t.refunded)::text,'feeMinor',e.fees::text,'operatingMinor',e.operating::text,
        'recordedSurplusMinor',CASE WHEN filters->'method'='null'::jsonb AND filters->'status'='null'::jsonb
          THEN (t.collected-t.refunded-e.fees-e.operating)::text ELSE NULL END,
        'coverage','retained_evidence_only','actualProfit',NULL)) INTO reply FROM totals t CROSS JOIN expenses e;
  END IF;
  IF octet_length(reply::text)>(CASE WHEN p_command->>'kind'='sheet_export' THEN 2097152 ELSE 1048576 END) THEN
    RAISE EXCEPTION USING ERRCODE='54000',MESSAGE='Complete report exceeds byte budget; narrow date scope'; END IF;
  PERFORM app_private.require_billing_runtime(p_handle,p_actor,p_session,false);
  RETURN reply;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.billing_sheet_reporting_source(),app_private.billing_read(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing;
GRANT EXECUTE ON FUNCTION app_private.billing_read(text,uuid,uuid,jsonb) TO stratum_billing;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
