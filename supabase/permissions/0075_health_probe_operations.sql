-- After0063. Exactly one machine writer, no table/identity/read/helper access. SOURCE ONLY, NOT RUN.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_health_probe;
GRANT EXECUTE ON FUNCTION app_private.health_probe_record(jsonb) TO stratum_health_probe;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
