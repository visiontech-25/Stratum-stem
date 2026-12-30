-- Run after 0068 as the installation operator. Keep the existing two billing entrypoints.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

-- Existing insert and deferred guards still enforce live membership, exact version,
-- challenge, audit and immutable history. No single cofounder can redirect payments.
CREATE FUNCTION app_private.require_policy_signers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE owner uuid;
BEGIN
  SELECT owner_id INTO STRICT owner FROM app_private.permanent_owner WHERE singleton;
  IF NEW.operation='policy_approve' AND (NEW.actor_id=owner OR EXISTS (
    SELECT 1 FROM app_private.billing_policy_versions WHERE version=NEW.version-1 AND actor_id=NEW.actor_id
  )) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Independent cofounder approval required';
  END IF;
  IF NEW.operation IN ('policy_publish','policy_withdraw') AND NEW.actor_id<>owner THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner decision required';
  END IF;
  -- Recheck the approver on publication, including approvals made before this migration.
  IF NEW.operation='policy_publish' AND NOT EXISTS (
    SELECT 1 FROM app_private.billing_policy_versions a
    JOIN app_private.billing_policy_versions d ON d.version=a.version-1 AND d.operation='policy_save'
    JOIN app_private.profiles p ON p.id=a.actor_id AND p.is_active AND p.membership_kind='cofounder'
    WHERE a.version=NEW.version-1 AND a.operation='policy_approve' AND a.fields=NEW.fields
      AND a.actor_id<>owner AND a.actor_id<>d.actor_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Independent approval no longer valid';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.require_policy_signers() FROM PUBLIC,anon,authenticated,service_role,stratum_billing;
CREATE TRIGGER billing_policy_signers BEFORE INSERT ON app_private.billing_policy_versions
  FOR EACH ROW EXECUTE FUNCTION app_private.require_policy_signers();

ALTER FUNCTION app_private.billing_read(text,uuid,uuid,jsonb) RENAME TO billing_before_signers_read;
REVOKE ALL ON FUNCTION app_private.billing_before_signers_read(text,uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,stratum_billing;
CREATE FUNCTION app_private.billing_read(p_handle text,p_actor uuid,p_session uuid,p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE reply jsonb; history jsonb;
BEGIN
  -- Delegate first: only an admitted active cofounder can read policy_current.
  reply:=app_private.billing_before_signers_read(p_handle,p_actor,p_session,p_command);
  IF p_command=jsonb_build_object('kind','policy_current') AND reply->>'state'='policy' THEN
    -- A withdrawal copies the latest version's fields, which may belong to an unpublished draft.
    -- Resolve the actual withdrawn Till from the publication, even outside the 20 displayed rows.
    SELECT coalesce(jsonb_agg(jsonb_build_object('version',v.version,'action',v.operation,
      'actor',v.actor_id,'at',v.recorded_at,'till',CASE WHEN v.operation='policy_withdraw' THEN (
        SELECT pub.fields->'policy'->>'tillNumber' FROM app_private.billing_policy_versions pub
          WHERE pub.operation='policy_publish' AND pub.version<v.version ORDER BY pub.version DESC LIMIT 1
      ) ELSE v.fields->'policy'->>'tillNumber' END) ORDER BY v.version DESC),'[]'::jsonb)
      INTO history FROM (SELECT version,operation,actor_id,recorded_at,fields FROM app_private.billing_policy_versions
        ORDER BY version DESC LIMIT 20) v;
    RETURN reply||jsonb_build_object('security',jsonb_build_object('history',history,
      'owner',EXISTS(SELECT 1 FROM app_private.permanent_owner WHERE singleton AND owner_id=p_actor),
      'ownDraft',EXISTS(SELECT 1 FROM app_private.billing_policy_versions v WHERE v.version=(reply->'record'->>'version')::integer AND v.actor_id=p_actor),
      'activeTill',app_private.billing_settings_active()->'policy'->>'tillNumber'));
  END IF;
  RETURN reply;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.billing_read(text,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION app_private.billing_read(text,uuid,uuid,jsonb) TO stratum_billing;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
