-- After migration0026 only; restores the same existing customer read signature, NOT RUN.
-- History uses the existing consumed 'read' context. Exactly nine grants remain; renamed account core stays nongranted.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
GRANT EXECUTE ON FUNCTION app_private.customer_read(text) TO stratum_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
