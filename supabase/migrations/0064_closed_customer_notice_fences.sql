-- After0063. SOURCE ONLY, NOT RUN. No table, role, callable grant or automatic withdrawal/history rewrite.
-- A closed customer may still choose account-only delivery for retained financial records.
-- New verified-email notice choices, new period-ended reminder claims and new dispatch releases are denied.
-- Already released sends/actual later provider evidence remain separate; closure cannot recall a provider request.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

CREATE FUNCTION app_private.guard_closed_customer_notice_choice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  IF (NEW.payment_receipt_preference IS DISTINCT FROM OLD.payment_receipt_preference
      AND NEW.payment_receipt_preference->>'delivery'='verified_email')
    OR (NEW.payment_reminder_preference IS DISTINCT FROM OLD.payment_reminder_preference
      AND NEW.payment_reminder_preference->>'delivery'='verified_email') THEN
    IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current customer service snapshot required'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||NEW.user_id::text,0));
    IF EXISTS(SELECT 1 FROM app_private.customer_service_closures WHERE user_id=NEW.user_id) THEN
      RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Closed customer cannot grant new email notice delivery'; END IF;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER customer_notice_service_access BEFORE UPDATE OF payment_receipt_preference,payment_reminder_preference
  ON app_private.customer_requests FOR EACH ROW EXECUTE FUNCTION app_private.guard_closed_customer_notice_choice();

CREATE FUNCTION app_private.guard_closed_customer_reminder_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
BEGIN
  -- Provider acceptance/negative delivery evidence does not authorize another send and must remain recordable.
  IF TG_OP='UPDATE' THEN
    IF OLD.dispatch_at IS NOT NULL OR NEW.dispatch_at IS NULL THEN RETURN NEW; END IF;
  END IF;
  IF current_setting('transaction_isolation') IS DISTINCT FROM 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current reminder service snapshot required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('customer:'||NEW.customer_id::text,0));
  IF EXISTS(SELECT 1 FROM app_private.customer_service_closures WHERE user_id=NEW.customer_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Closed customer cannot start a renewal reminder dispatch'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER billing_reminder_service_claim BEFORE INSERT ON app_private.billing_reminder_attempts
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_closed_customer_reminder_dispatch();
CREATE TRIGGER billing_reminder_service_dispatch BEFORE UPDATE OF dispatch_at ON app_private.billing_reminder_attempts
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_closed_customer_reminder_dispatch();

REVOKE ALL ON FUNCTION app_private.guard_closed_customer_notice_choice(),app_private.guard_closed_customer_reminder_dispatch()
  FROM PUBLIC,anon,authenticated,service_role,stratum_admin,stratum_customer,stratum_payment_customer,stratum_billing,
    stratum_billing_delivery,stratum_billing_evidence,stratum_support,stratum_rights,stratum_audit,stratum_health_probe;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
