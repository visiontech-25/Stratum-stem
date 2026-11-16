-- Sole redacted read entrypoint, after0038. No raw tables/core helper grants. NOT RUN, 2026-11-11.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
GRANT USAGE ON SCHEMA app_private TO stratum_audit;
GRANT EXECUTE ON FUNCTION app_private.audit_read(text,uuid,uuid,jsonb) TO stratum_audit;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
