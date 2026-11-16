-- Exactly two private contact-settings operations and one sanitized public projection. NOT RUN, 2026-11-10.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT USAGE ON SCHEMA app_private TO stratum_settings;
GRANT EXECUTE ON FUNCTION app_private.settings_read(text,uuid,uuid),app_private.settings_change(text,uuid,uuid,jsonb,uuid,uuid) TO stratum_settings;
GRANT EXECUTE ON FUNCTION public.read_published_contact_settings() TO anon,authenticated;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
