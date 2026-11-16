-- After0065/grant0077, before0066. Two isolated capabilities; no login or table access.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
CREATE ROLE stratum_iot_admin NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE stratum_iot_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON SCHEMA app_private,app_auth_bridge FROM stratum_iot_admin,stratum_iot_reader;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private,app_auth_bridge FROM stratum_iot_admin,stratum_iot_reader;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private,app_auth_bridge FROM stratum_iot_admin,stratum_iot_reader;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private,app_auth_bridge FROM stratum_iot_admin,stratum_iot_reader;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
