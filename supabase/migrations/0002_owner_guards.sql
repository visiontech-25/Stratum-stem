-- M1 permanent-owner guards for review.
-- Requires permissions/0001_roles.sql, permissions/0003_auth_bridge.sql,
-- and migrations/0001_identity_storage.sql, in that order.
-- PostgreSQL 16+. Not executed or independently reviewed. Infrastructure owners
-- can alter/disable guards: that residual boundary is not an application role.
BEGIN;
SET LOCAL ROLE stratum_migrator;

CREATE FUNCTION app_private.lock_owner_invariant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  -- All protected statements acquire this lock before taking any row locks.
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  RETURN NULL;
END;
$function$;

CREATE FUNCTION app_private.assert_owner_invariant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  bootstrap_closed boolean;
  registered_owner uuid;
  registry_count bigint;
  superuser_count bigint;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  SELECT b.closed INTO bootstrap_closed
    FROM app_private.bootstrap_state AS b WHERE b.singleton IS TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Owner bootstrap state must exist';
  END IF;
  SELECT count(*) INTO registry_count FROM app_private.permanent_owner;
  SELECT count(*) INTO superuser_count FROM app_private.profiles WHERE role = 'superuser';
  IF EXISTS (SELECT 1 FROM app_private.bootstrap_contexts) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Bootstrap context cannot survive a transaction';
  END IF;
  IF NOT bootstrap_closed THEN
    IF registry_count <> 0 OR superuser_count <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Owner establishment must close bootstrap atomically';
    END IF;
    RETURN NULL;
  END IF;
  IF registry_count <> 1 OR superuser_count <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Exactly one permanent active owner is required';
  END IF;
  SELECT o.owner_id INTO registered_owner FROM app_private.permanent_owner AS o
    WHERE o.singleton IS TRUE;
  IF registered_owner IS NULL OR NOT EXISTS (
    SELECT 1 FROM app_private.profiles AS p
      JOIN app_auth_bridge.users AS u ON u.id = p.id
    WHERE p.id = registered_owner AND p.role = 'superuser'
      AND p.membership_kind = 'cofounder' AND p.is_active
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Permanent owner identity and active membership must match';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE FUNCTION app_private.guard_owner_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  bootstrap_owner uuid;
  bootstrap_open boolean;
  is_protected boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    is_protected := OLD.role = 'superuser' OR EXISTS (
      SELECT 1 FROM app_private.permanent_owner AS o WHERE o.owner_id = OLD.id
    );
    IF TG_OP = 'DELETE' THEN
      IF is_protected THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Permanent owner cannot be deleted';
      END IF;
      RETURN OLD;
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.public_profile_id IS DISTINCT FROM OLD.public_profile_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Profile identity and creation evidence are immutable';
    END IF;
    IF is_protected AND (
      NEW.role IS DISTINCT FROM OLD.role
      OR NEW.membership_kind IS DISTINCT FROM OLD.membership_kind
      OR NEW.is_active IS DISTINCT FROM OLD.is_active
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Permanent owner membership cannot change';
    END IF;
  END IF;

  IF NEW.role = 'superuser' THEN
    IF NOT NEW.is_active OR NEW.membership_kind <> 'cofounder' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Permanent owner must be an active cofounder';
    END IF;
    -- An established owner may change ordinary own-profile fields, not authority.
    IF TG_OP = 'UPDATE' AND OLD.role = 'superuser' AND EXISTS (
      SELECT 1 FROM app_private.permanent_owner AS o WHERE o.owner_id = NEW.id
    ) THEN
      RETURN NEW;
    END IF;
    SELECT c.owner_id INTO bootstrap_owner FROM app_private.bootstrap_contexts AS c
      WHERE c.transaction_id = pg_catalog.txid_current()
        AND c.backend_pid = pg_catalog.pg_backend_pid();
    SELECT NOT b.closed INTO bootstrap_open FROM app_private.bootstrap_state AS b
      WHERE b.singleton IS TRUE;
    IF bootstrap_open IS DISTINCT FROM TRUE OR bootstrap_owner IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Superuser establishment requires the operator bootstrap';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION app_private.guard_owner_registry()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  bootstrap_owner uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Permanent owner registry is immutable';
  END IF;
  SELECT c.owner_id INTO bootstrap_owner FROM app_private.bootstrap_contexts AS c
    WHERE c.transaction_id = pg_catalog.txid_current()
      AND c.backend_pid = pg_catalog.pg_backend_pid();
  IF bootstrap_owner IS DISTINCT FROM NEW.owner_id OR NOT EXISTS (
    SELECT 1 FROM app_private.bootstrap_state AS b WHERE b.singleton AND NOT b.closed
  ) OR NOT EXISTS (
    SELECT 1 FROM app_private.profiles AS p WHERE p.id = NEW.owner_id
      AND p.role = 'superuser' AND p.membership_kind = 'cofounder' AND p.is_active
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Registry establishment requires the matching operator bootstrap';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION app_private.guard_bootstrap_state()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Bootstrap state cannot be inserted or deleted';
  END IF;
  IF OLD.closed OR NOT NEW.closed OR NEW.singleton IS DISTINCT FROM OLD.singleton
    OR NEW.closed_at IS NULL OR NOT EXISTS (
      SELECT 1 FROM app_private.bootstrap_contexts AS c
        JOIN app_private.permanent_owner AS o ON o.owner_id = c.owner_id
      WHERE c.transaction_id = pg_catalog.txid_current()
        AND c.backend_pid = pg_catalog.pg_backend_pid()
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Bootstrap can only close once with its matching owner';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION app_private.deny_identity_truncate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Identity and bootstrap storage cannot be truncated';
END;
$function$;

CREATE TRIGGER owner_lock_profiles BEFORE INSERT OR UPDATE OR DELETE ON app_private.profiles
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.lock_owner_invariant();
CREATE TRIGGER owner_lock_registry BEFORE INSERT OR UPDATE OR DELETE ON app_private.permanent_owner
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.lock_owner_invariant();
CREATE TRIGGER owner_lock_bootstrap BEFORE INSERT OR UPDATE OR DELETE ON app_private.bootstrap_state
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.lock_owner_invariant();
CREATE TRIGGER owner_lock_context BEFORE INSERT OR UPDATE OR DELETE ON app_private.bootstrap_contexts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.lock_owner_invariant();
CREATE TRIGGER owner_guard_profile BEFORE INSERT OR UPDATE OR DELETE ON app_private.profiles
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_owner_profile();
CREATE TRIGGER owner_guard_registry BEFORE INSERT OR UPDATE OR DELETE ON app_private.permanent_owner
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_owner_registry();
CREATE TRIGGER owner_guard_bootstrap BEFORE INSERT OR UPDATE OR DELETE ON app_private.bootstrap_state
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_bootstrap_state();

CREATE CONSTRAINT TRIGGER owner_invariant_profiles AFTER INSERT OR UPDATE OR DELETE ON app_private.profiles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.assert_owner_invariant();
CREATE CONSTRAINT TRIGGER owner_invariant_registry AFTER INSERT OR UPDATE OR DELETE ON app_private.permanent_owner
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.assert_owner_invariant();
CREATE CONSTRAINT TRIGGER owner_invariant_bootstrap AFTER INSERT OR UPDATE OR DELETE ON app_private.bootstrap_state
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.assert_owner_invariant();
CREATE CONSTRAINT TRIGGER owner_context_commit AFTER INSERT OR UPDATE OR DELETE ON app_private.bootstrap_contexts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.assert_owner_invariant();

CREATE TRIGGER owner_no_truncate_profiles BEFORE TRUNCATE ON app_private.profiles
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.deny_identity_truncate();
CREATE TRIGGER owner_no_truncate_registry BEFORE TRUNCATE ON app_private.permanent_owner
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.deny_identity_truncate();
CREATE TRIGGER owner_no_truncate_bootstrap BEFORE TRUNCATE ON app_private.bootstrap_state
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.deny_identity_truncate();
CREATE TRIGGER owner_no_truncate_context BEFORE TRUNCATE ON app_private.bootstrap_contexts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.deny_identity_truncate();

-- Nondeferrable RESTRICT/NO ACTION Auth FKs in 0001 also prevent deleting or
-- changing the referenced Auth UUID. TRUNCATE auth.users CASCADE fires the
-- protected table triggers above. Supported same-UUID credential changes remain valid.
REVOKE EXECUTE ON FUNCTION app_private.lock_owner_invariant(), app_private.assert_owner_invariant(),
  app_private.guard_owner_profile(), app_private.guard_owner_registry(),
  app_private.guard_bootstrap_state(), app_private.deny_identity_truncate()
  FROM PUBLIC, anon, authenticated, service_role, stratum_admin, stratum_ingest,
    stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;
COMMIT;
