-- Customer-onboarding policy role only. Authored 2026-11-10, NOT RUN.
-- After original/customer/credential/media/profile/plan/legal branches; no login or activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_policies NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_policies;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_policies;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_policies;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_policies;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
