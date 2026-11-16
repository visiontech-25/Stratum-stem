-- Fixed purpose-separated inquiry grants. After roles0021/migration0015. Authored; NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;
GRANT EXECUTE ON FUNCTION app_private.inquiry_submit(jsonb),app_private.inquiry_confirm(text) TO stratum_inquiry_intake;
GRANT EXECUTE ON FUNCTION app_private.inquiry_read(text,uuid,uuid,jsonb),app_private.inquiry_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_inquiry_staff;
GRANT EXECUTE ON FUNCTION app_private.inquiry_delivery_claim(uuid,uuid,text),app_private.inquiry_delivery_evidence(uuid,uuid,uuid) TO stratum_inquiry_delivery;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
