-- After0066. Two exact callables per capability; no table/helper access or public credential access.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_iot_admin,stratum_iot_reader;
GRANT EXECUTE ON FUNCTION app_private.iot_admin_read(text,uuid,uuid,uuid),
  app_private.iot_admin_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_iot_admin;
GRANT EXECUTE ON FUNCTION app_private.iot_live_claim(text),app_private.iot_live_record(text,uuid,integer,jsonb) TO stratum_iot_reader;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
