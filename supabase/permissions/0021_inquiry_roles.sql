-- Three purpose-limited inquiry capabilities, not three databases. Authored 2026-11-10; NOT RUN.
-- After FAQ prerequisites. Intake has no read, staff has no provider claim, delivery has no arbitrary recipient.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_inquiry_intake NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_inquiry_staff NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_inquiry_delivery NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM stratum_inquiry_intake,stratum_inquiry_staff,stratum_inquiry_delivery;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
