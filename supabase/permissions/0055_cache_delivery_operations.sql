-- Two fixed cache delivery operations only; no enqueue/table/Auth/content authority. NOT RUN, 2026-11-10.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_cache_delivery;
GRANT EXECUTE ON FUNCTION app_private.cache_delivery_claim(uuid),app_private.cache_delivery_evidence(jsonb) TO stratum_cache_delivery;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
