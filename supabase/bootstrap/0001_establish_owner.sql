-- Operator-only installer, NOT an invocation and NOT a real owner bootstrap.
-- Requires permissions/0001_roles.sql, permissions/0003_auth_bridge.sql,
-- migrations/0001_identity_storage.sql and migrations/0002_owner_guards.sql.
-- PostgreSQL 16+. Unexecuted/unreviewed.
-- Grant stratum_bootstrap only to a separately authorised ceremony operator;
-- never to an application LOGIN, anon, authenticated or service_role.
BEGIN;
SET LOCAL ROLE stratum_migrator;

CREATE FUNCTION app_private.operator_establish_owner(
  p_owner_id uuid,
  p_auth_session_id uuid,
  p_full_name text,
  p_review_reference text
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  bootstrap_closed boolean;
  verified_email text;
  observed_at timestamptz;
  accepted_kinds bigint;
BEGIN
  -- This shared lock precedes all protected row locks, including concurrent
  -- attempts with different identities. Runtime roles cannot invoke this function.
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  SELECT b.closed INTO bootstrap_closed FROM app_private.bootstrap_state AS b
    WHERE b.singleton IS TRUE FOR UPDATE;
  IF NOT FOUND OR bootstrap_closed IS DISTINCT FROM FALSE
    OR EXISTS (SELECT 1 FROM app_private.permanent_owner)
    OR EXISTS (SELECT 1 FROM app_private.profiles WHERE role = 'superuser')
    OR EXISTS (SELECT 1 FROM app_private.bootstrap_contexts) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Owner bootstrap is unavailable or already closed';
  END IF;
  IF p_owner_id IS NULL OR p_auth_session_id IS NULL
    OR p_full_name IS NULL OR length(btrim(p_full_name)) NOT BETWEEN 1 AND 120
    OR p_full_name ~ '[[:cntrl:]]'
    OR p_review_reference IS NULL
    OR p_review_reference !~ '^[A-Z0-9][A-Z0-9._-]{0,79}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Explicit identity, session, name and nonsecret review reference are required';
  END IF;
  -- Measure only after waiting for the shared bootstrap lock; a queued ceremony
  -- must not validate an expired session against its pre-lock start time.
  observed_at := pg_catalog.clock_timestamp();

  -- Operator prerequisites ALSO include independently inspecting the live,
  -- server-confirmed signed identity/session and supported Google/email access.
  -- Merely knowing these UUIDs or an email is not that inspection. Nullable Auth
  -- columns and a factor-wide challenge timestamp alone do not prove a fresh,
  -- session-bound step-up; this function makes no such provenance claim.
  SELECT lower(btrim(u.email)) INTO verified_email
    FROM app_auth_bridge.users AS u JOIN app_auth_bridge.sessions AS s ON s.user_id = u.id
      JOIN app_auth_bridge.mfa_factors AS f ON f.id = s.factor_id AND f.user_id = u.id
    WHERE u.id = p_owner_id AND s.id = p_auth_session_id
      AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at <= observed_at
      AND length(btrim(u.email)) BETWEEN 3 AND 320
      AND (u.banned_until IS NULL OR u.banned_until <= observed_at)
      AND s.aal::text = 'aal2' AND (s.not_after IS NULL OR s.not_after > observed_at)
      AND f.factor_type::text = 'totp' AND f.status::text = 'verified';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verified live identity and current TOTP AAL2 session are required';
  END IF;

  -- No fabricated legal documents or automatic assent. The identity must have
  -- explicitly accepted both currently effective approved STAFF documents first.
  SELECT count(DISTINCT d.kind) INTO accepted_kinds
    FROM app_private.legal_documents AS d
      JOIN app_private.legal_acceptances AS a ON a.document_id = d.id
    WHERE d.audience = 'staff' AND d.retired_at IS NULL AND d.effective_at <= observed_at
      AND a.user_id = p_owner_id AND a.accepted_at <= observed_at
      AND a.accepted_at >= greatest(d.effective_at, d.created_at)
      AND ((d.kind = 'terms' AND a.acceptance_kind = 'terms')
        OR (d.kind = 'privacy' AND a.acceptance_kind = 'privacy_acknowledgement'));
  IF accepted_kinds <> 2 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Current staff terms and privacy acknowledgement are required';
  END IF;

  SET CONSTRAINTS app_private.owner_invariant_profiles,
    app_private.owner_invariant_registry, app_private.owner_invariant_bootstrap,
    app_private.owner_context_commit DEFERRED;
  INSERT INTO app_private.bootstrap_contexts (transaction_id, backend_pid, owner_id)
    VALUES (pg_catalog.txid_current(), pg_catalog.pg_backend_pid(), p_owner_id);
  INSERT INTO app_private.profiles (id, email, full_name, membership_kind, role, is_active)
    VALUES (p_owner_id, verified_email, btrim(p_full_name), 'cofounder', 'superuser', true)
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email,
      membership_kind = EXCLUDED.membership_kind, role = EXCLUDED.role,
      is_active = true, version = app_private.profiles.version + 1,
      updated_at = observed_at;
  -- Existing profile identity/publication choices and customer/legal/consent
  -- history are retained. This procedure never deletes or rewrites customers.
  INSERT INTO app_private.permanent_owner (singleton, owner_id, established_at)
    VALUES (true, p_owner_id, observed_at);
  UPDATE app_private.bootstrap_state SET closed = true, closed_at = observed_at
    WHERE singleton IS TRUE;
  UPDATE app_private.staff_sessions SET revoked_at = coalesce(revoked_at, observed_at)
    WHERE user_id = p_owner_id AND revoked_at IS NULL;
  INSERT INTO app_private.audit_events
    (actor_id, operation, target_id, correlation_id, outcome, safe_details, recorded_at)
    VALUES (p_owner_id, 'owner.bootstrap', p_owner_id, gen_random_uuid(), 'committed',
      jsonb_build_object('review_reference', p_review_reference, 'operator_only', true), observed_at);
  DELETE FROM app_private.bootstrap_contexts
    WHERE transaction_id = pg_catalog.txid_current() AND backend_pid = pg_catalog.pg_backend_pid();
  -- Force the final state check now, and retain deferred commit protection for
  -- the rest of this explicit ceremony transaction. Exceptions roll back all work.
  SET CONSTRAINTS app_private.owner_invariant_profiles,
    app_private.owner_invariant_registry, app_private.owner_invariant_bootstrap,
    app_private.owner_context_commit IMMEDIATE;
  SET CONSTRAINTS app_private.owner_invariant_profiles,
    app_private.owner_invariant_registry, app_private.owner_invariant_bootstrap,
    app_private.owner_context_commit DEFERRED;
  RETURN p_owner_id;
END;
$function$;
REVOKE ALL ON FUNCTION app_private.operator_establish_owner(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, stratum_admin, stratum_ingest,
    stratum_payment, stratum_outbox, stratum_demo;
GRANT USAGE ON SCHEMA app_private TO stratum_bootstrap;
GRANT EXECUTE ON FUNCTION app_private.operator_establish_owner(uuid, uuid, text, text)
  TO stratum_bootstrap;
COMMIT;
