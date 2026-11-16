-- Exact customer-onboarding policy operations only. Authored 2026-11-10, NOT RUN.
-- After permissions0017 and migration0013; no login/password or policy/eligibility activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_policies;
GRANT EXECUTE ON FUNCTION app_private.policy_list(text,uuid,uuid),app_private.policy_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_policies;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
