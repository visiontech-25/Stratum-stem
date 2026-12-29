-- Owner-approved 2026-11-18 exception: the permanent owner need not acknowledge
-- staff terms/privacy. Other staff and all customer requirements stay unchanged.
-- Apply once after 0067 using the reviewed operator, never a runtime LOGIN.
-- Preserves Auth UUID, email verification, own TOTP/AAL2, revocation, all owner
-- guards, existing function signatures/grants, transaction locking and audit.
BEGIN;
SET LOCAL ROLE stratum_migrator;

CREATE OR REPLACE FUNCTION app_private.operator_establish_owner(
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
BEGIN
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
  observed_at := pg_catalog.clock_timestamp();
  -- The private operator also verifies signed/live same-session evidence.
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

  -- Explicit owner exception; do not manufacture legal documents or assent.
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
  INSERT INTO app_private.permanent_owner (singleton, owner_id, established_at)
    VALUES (true, p_owner_id, observed_at);
  UPDATE app_private.bootstrap_state SET closed = true, closed_at = observed_at
    WHERE singleton IS TRUE;
  UPDATE app_private.staff_sessions SET revoked_at = coalesce(revoked_at, observed_at)
    WHERE user_id = p_owner_id AND revoked_at IS NULL;
  INSERT INTO app_private.audit_events
    (actor_id, operation, target_id, correlation_id, outcome, safe_details, recorded_at)
    VALUES (p_owner_id, 'owner.bootstrap', p_owner_id, gen_random_uuid(), 'committed',
      jsonb_build_object('review_reference', p_review_reference, 'operator_only', true,
        'owner_terms_exempt', true), observed_at);
  DELETE FROM app_private.bootstrap_contexts
    WHERE transaction_id = pg_catalog.txid_current() AND backend_pid = pg_catalog.pg_backend_pid();
  SET CONSTRAINTS app_private.owner_invariant_profiles,
    app_private.owner_invariant_registry, app_private.owner_invariant_bootstrap,
    app_private.owner_context_commit IMMEDIATE;
  SET CONSTRAINTS app_private.owner_invariant_profiles,
    app_private.owner_invariant_registry, app_private.owner_invariant_bootstrap,
    app_private.owner_context_commit DEFERRED;
  RETURN p_owner_id;
END;
$function$;
COMMENT ON FUNCTION app_private.operator_establish_owner(uuid, uuid, text, text)
  IS 'permanent-owner-no-policy-v1: operator-only verified live UUID/TOTP ceremony; no fabricated policy assent.';

CREATE OR REPLACE FUNCTION app_private.require_live_staff_identity(
  p_user_id uuid, p_auth_session_id uuid, p_expected_factor_id uuid DEFAULT NULL
)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  observed_at timestamptz := pg_catalog.clock_timestamp();
  factor_id uuid;
  accepted_kinds bigint;
BEGIN
  IF p_user_id IS NULL OR p_auth_session_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verified private staff access is required';
  END IF;
  SELECT s.factor_id INTO factor_id
    FROM app_auth_bridge.users AS u
    JOIN app_auth_bridge.sessions AS s ON s.user_id = u.id
    JOIN app_auth_bridge.mfa_factors AS f ON f.id = s.factor_id AND f.user_id = u.id
    JOIN app_private.profiles AS p ON p.id = u.id
    WHERE u.id = p_user_id AND s.id = p_auth_session_id
      AND u.email_confirmed_at IS NOT NULL AND u.email_confirmed_at <= observed_at
      AND length(pg_catalog.btrim(u.email)) BETWEEN 3 AND 320
      AND (u.banned_until IS NULL OR u.banned_until <= observed_at)
      AND s.aal::text = 'aal2' AND (s.not_after IS NULL OR s.not_after > observed_at)
      AND s.created_at IS NOT NULL AND pg_catalog.isfinite(s.created_at)
      AND s.created_at <= observed_at
      AND NOT EXISTS (
        SELECT 1 FROM app_private.staff_auth_session_revocations AS r
          WHERE r.user_id = u.id AND r.auth_session_id = s.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM app_private.staff_identity_revocations AS r
          WHERE r.user_id = u.id AND s.created_at <= r.auth_sessions_issued_through
      )
      AND f.factor_type::text = 'totp' AND f.status::text = 'verified'
      AND (p_expected_factor_id IS NULL OR f.id = p_expected_factor_id)
      AND p.is_active
      AND (p.role <> 'superuser' OR EXISTS (
        SELECT 1 FROM app_private.permanent_owner AS o WHERE o.owner_id = p.id
      ));
  IF NOT FOUND OR factor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM app_private.bootstrap_state AS b
      JOIN app_private.permanent_owner AS o ON o.singleton = b.singleton
      JOIN app_private.profiles AS owner ON owner.id = o.owner_id
    WHERE b.singleton IS TRUE AND b.closed AND owner.is_active
      AND owner.role = 'superuser' AND owner.membership_kind = 'cofounder'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verified private staff access is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_private.permanent_owner AS o WHERE o.owner_id = p_user_id) THEN
    SELECT count(DISTINCT d.kind) INTO accepted_kinds
      FROM app_private.legal_documents AS d
        JOIN app_private.legal_acceptances AS a ON a.document_id = d.id
      WHERE d.audience = 'staff' AND d.retired_at IS NULL AND d.effective_at <= observed_at
        AND a.user_id = p_user_id AND a.accepted_at <= observed_at
        AND a.accepted_at >= greatest(d.created_at, d.effective_at)
        AND ((d.kind = 'terms' AND a.acceptance_kind = 'terms')
          OR (d.kind = 'privacy' AND a.acceptance_kind = 'privacy_acknowledgement'));
    IF accepted_kinds <> 2 THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Current staff policy acceptance is required';
    END IF;
  END IF;
  RETURN factor_id;
END;
$function$;
COMMENT ON FUNCTION app_private.require_live_staff_identity(uuid, uuid, uuid)
  IS 'permanent-owner-no-policy-v1: only the registered permanent owner is exempt from staff policy assent; identity/MFA/revocation stay required.';
COMMIT;
