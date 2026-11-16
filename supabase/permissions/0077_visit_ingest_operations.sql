-- After0065. Exactly one fixed writer, no table/identity/read/helper access. SOURCE ONLY, NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_visit_ingest;
GRANT EXECUTE ON FUNCTION app_private.visit_record(jsonb) TO stratum_visit_ingest;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
