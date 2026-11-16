-- FAQ-only restricted role. Authored 2026-11-10, NOT VERIFIED/NOT RUN.
-- Requires all preceding branches including policy; no login, password or activation.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_faq NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_faq;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_faq;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_faq;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_faq;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
