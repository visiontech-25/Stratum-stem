-- M1 trusted private sessions and authorization. PostgreSQL 16+.
-- Prerequisites: permissions/0001_roles.sql, permissions/0003_auth_bridge.sql,
-- migrations/0001_identity_storage.sql, migrations/0002_owner_guards.sql.
-- Local authoring only; NOT applied or verified.
-- No LOGIN, credential, provider configuration or owner ceremony is performed.
-- The admin BFF must independently verify the signed token AND live Auth user,
-- session, TOTP assurance and exact challenge provenance before calling these APIs.
-- Auth rows alone cannot prove which website/challenge produced a signed session.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

ALTER TABLE app_private.staff_sessions
  ADD COLUMN id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  ADD COLUMN auth_factor_id uuid,
  ADD CONSTRAINT staff_session_public_id UNIQUE (id),
  ADD CONSTRAINT staff_session_time_bounds CHECK (
    last_seen_at >= created_at AND absolute_expires_at > created_at
    AND (revoked_at IS NULL OR revoked_at >= created_at)
  );
-- Preexisting sessions have no verified factor binding and cannot pass admission
-- checks. Do not backfill a claimed assurance from a stored boolean or metadata.
-- A verified Auth session gets one private handle, not a renewable eight-hour
-- clock. Historical factor-bound rows retain that admission fence; an expired,
-- inactive or lost handle requires a genuinely new Auth session.
CREATE UNIQUE INDEX one_private_handle_per_auth_session
  ON app_private.staff_sessions (user_id, auth_session_id)
  WHERE auth_factor_id IS NOT NULL;

CREATE TABLE app_private.staff_auth_session_revocations (
  user_id uuid NOT NULL,
  auth_session_id uuid NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp() CHECK (pg_catalog.isfinite(revoked_at)),
  reason text NOT NULL CHECK (reason IN ('logout','single_session','all_sessions','recovery','deactivation')),
  correlation_id uuid NOT NULL,
  PRIMARY KEY (user_id, auth_session_id)
);
CREATE TABLE app_private.staff_identity_revocations (
  user_id uuid PRIMARY KEY,
  auth_sessions_issued_through timestamptz NOT NULL CHECK (pg_catalog.isfinite(auth_sessions_issued_through)),
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  reason text NOT NULL CHECK (reason IN ('all_sessions','recovery','deactivation')),
  correlation_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp() CHECK (pg_catalog.isfinite(recorded_at)),
  CHECK (auth_sessions_issued_through <= recorded_at)
);
-- No FK to auth.sessions: Auth session removal must not erase a private denial.
-- The issuance cutoff also fences older Auth sessions which never obtained a
-- private handle. A refresh of an old session cannot restart its issuance clock.

CREATE TABLE app_private.staff_operation_policies (
  operation text PRIMARY KEY CHECK (length(operation) BETWEEN 1 AND 80),
  purpose text NOT NULL CHECK (purpose IN ('own_profile','membership','security')),
  target_scope text NOT NULL CHECK (target_scope IN ('self','member','invitation','session','directory')),
  access_kind text NOT NULL CHECK (access_kind IN ('self','cofounder','membership')),
  requires_step_up boolean NOT NULL
);
INSERT INTO app_private.staff_operation_policies
  (operation, purpose, target_scope, access_kind, requires_step_up) VALUES
  ('profile.read', 'own_profile', 'self', 'self', false),
  ('profile.update', 'own_profile', 'self', 'self', false),
  ('members.directory', 'membership', 'directory', 'cofounder', false),
  ('members.invite', 'membership', 'invitation', 'membership', true),
  ('members.resend', 'membership', 'invitation', 'membership', true),
  ('members.revoke_invitation', 'membership', 'invitation', 'membership', true),
  ('members.update', 'membership', 'member', 'membership', true),
  ('members.permissions', 'membership', 'member', 'membership', true),
  ('members.deactivate', 'membership', 'member', 'membership', true),
  ('members.remove', 'membership', 'member', 'membership', true),
  ('members.reclassify', 'membership', 'member', 'membership', true),
  ('sessions.list', 'security', 'self', 'self', false),
  ('sessions.logout', 'security', 'self', 'self', false),
  ('sessions.revoke', 'security', 'session', 'self', true),
  ('sessions.revoke_all', 'security', 'self', 'self', true);
-- Future capabilities need a reviewed migration and a fixed operation, not a
-- request-selected policy/table/function name. Membership handlers follow in M2.

CREATE TABLE app_private.staff_mfa_verifications (
  challenge_id uuid PRIMARY KEY,
  session_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  auth_session_id uuid NOT NULL,
  factor_id uuid NOT NULL,
  operation text NOT NULL REFERENCES app_private.staff_operation_policies(operation) ON DELETE RESTRICT,
  target_key text NOT NULL CHECK (length(target_key) BETWEEN 1 AND 160),
  verified_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (expires_at > verified_at AND expires_at <= verified_at + interval '5 minutes')
);
-- Keep the replay ledger when a grant is replaced, used, expired or revoked.
-- Retention/anonymization needs a separate reviewed operation, not DELETE grants.
ALTER TABLE app_private.step_up_grants
  ADD COLUMN challenge_id uuid REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  ADD COLUMN revoked_at timestamptz,
  ADD CONSTRAINT staff_step_up_time_bounds CHECK (
    expires_at > verified_at AND (consumed_at IS NULL OR consumed_at >= verified_at)
    AND (revoked_at IS NULL OR revoked_at >= verified_at)
  );
ALTER TABLE app_private.operation_contexts
  ADD COLUMN challenge_id uuid REFERENCES app_private.staff_mfa_verifications(challenge_id) ON DELETE RESTRICT,
  ADD COLUMN correlation_id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  ADD CONSTRAINT staff_context_operation FOREIGN KEY (operation)
    REFERENCES app_private.staff_operation_policies(operation) ON DELETE RESTRICT,
  ADD CONSTRAINT staff_context_target_length CHECK (length(target_key) BETWEEN 1 AND 160),
  ADD CONSTRAINT staff_context_purpose CHECK (purpose IN ('own_profile','membership','security'));
CREATE UNIQUE INDEX one_staff_context_per_backend ON app_private.operation_contexts (backend_pid);
CREATE TABLE app_private.staff_operation_receipts (
  transaction_id bigint PRIMARY KEY,
  backend_pid integer NOT NULL UNIQUE,
  created_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(created_at)),
  consumed_at timestamptz,
  finished_at timestamptz,
  UNIQUE (transaction_id, backend_pid),
  CHECK (consumed_at IS NULL OR (pg_catalog.isfinite(consumed_at) AND consumed_at >= created_at)),
  CHECK (finished_at IS NULL OR (consumed_at IS NOT NULL AND pg_catalog.isfinite(finished_at)
    AND finished_at >= consumed_at))
);
ALTER TABLE app_private.operation_contexts
  ADD CONSTRAINT staff_context_receipt FOREIGN KEY (transaction_id, backend_pid)
    REFERENCES app_private.staff_operation_receipts(transaction_id, backend_pid) ON DELETE RESTRICT;
-- A receipt never grants authority. It survives finish and even an early SET
-- CONSTRAINTS check. Only begin in a DIFFERENT transaction on that same backend
-- may replace its prior receipt; requests do not accumulate a per-action ledger.
-- No runtime role may read, forge, update, truncate or delete these markers.
ALTER TABLE app_private.staff_operation_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.staff_mfa_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.staff_auth_session_revocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.staff_identity_revocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.staff_operation_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.staff_operation_policies, app_private.staff_mfa_verifications,
  app_private.staff_auth_session_revocations, app_private.staff_identity_revocations,
  app_private.staff_operation_receipts
  FROM PUBLIC, anon, authenticated, service_role, stratum_admin, stratum_ingest,
    stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;

CREATE FUNCTION app_private.require_live_staff_identity(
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
      -- Only original server-maintained Auth-session issuance may cross an
      -- identity-wide revocation fence. Missing/unsupported provenance is an
      -- activation blocker, never repaired with JWT iat or a refreshed token.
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
  RETURN factor_id;
END;
$function$;

CREATE FUNCTION app_private.require_live_staff_session(
  p_handle_digest text, p_user_id uuid, p_auth_session_id uuid
)
RETURNS app_private.staff_sessions LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  private_session app_private.staff_sessions;
  observed_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT s.* INTO private_session FROM app_private.staff_sessions AS s
    WHERE s.handle_digest = p_handle_digest AND s.user_id = p_user_id
      AND s.auth_session_id = p_auth_session_id;
  IF NOT FOUND OR p_handle_digest IS NULL OR p_handle_digest !~ '^[a-f0-9]{64}$'
    OR NOT private_session.aal2 OR private_session.auth_factor_id IS NULL
    OR private_session.revoked_at IS NOT NULL
    OR private_session.created_at > observed_at OR private_session.last_seen_at > observed_at
    OR private_session.last_seen_at <= observed_at - interval '30 minutes'
    OR private_session.absolute_expires_at <= observed_at THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verified private staff access is required';
  END IF;
  PERFORM app_private.require_live_staff_identity(
    private_session.user_id, private_session.auth_session_id, private_session.auth_factor_id
  );
  RETURN private_session;
END;
$function$;

CREATE FUNCTION app_private.validate_staff_operation_target(
  p_policy app_private.staff_operation_policies, p_target_key text, p_user_id uuid
)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  IF p_target_key IS NULL OR length(p_target_key) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid fixed operation target';
  END IF;
  IF p_policy.target_scope = 'directory' THEN
    IF p_target_key <> 'directory' THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fixed operation target does not match';
    END IF;
  ELSE
    IF p_target_key !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid fixed operation target';
    END IF;
    IF p_policy.target_scope = 'self' AND p_target_key <> p_user_id::text THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fixed operation target does not match';
    END IF;
    IF p_policy.target_scope = 'session' AND NOT EXISTS (
      SELECT 1 FROM app_private.staff_sessions AS s WHERE s.id = p_target_key::uuid AND s.user_id = p_user_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fixed operation target does not match';
    END IF;
    IF p_policy.target_scope = 'member' AND NOT EXISTS (
      SELECT 1 FROM app_private.profiles AS p WHERE p.id = p_target_key::uuid
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fixed operation target does not match';
    END IF;
    IF p_policy.target_scope = 'invitation' AND p_policy.operation <> 'members.invite' AND NOT EXISTS (
      SELECT 1 FROM app_private.staff_invitations AS i WHERE i.id = p_target_key::uuid
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fixed operation target does not match';
    END IF;
  END IF;
  IF p_policy.access_kind IN ('cofounder','membership') AND NOT EXISTS (
    SELECT 1 FROM app_private.profiles AS p WHERE p.id = p_user_id AND p.is_active AND p.membership_kind = 'cofounder'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Current cofounder access is required';
  END IF;
END;
$function$;

CREATE FUNCTION app_private.admit_staff_session(
  p_handle_digest text, p_user_id uuid, p_auth_session_id uuid
)
RETURNS TABLE (session_id uuid, absolute_expires_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  observed_at timestamptz;
  verified_factor uuid;
BEGIN
  IF p_handle_digest IS NULL OR p_handle_digest !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid private session handle';
  END IF;
  -- M1 deliberately serializes authority/session operations on the existing
  -- owner lock BEFORE row locks. Profile guards acquire the same lock. Keep the
  -- BFF transaction short; never hold it while contacting Auth or a provider.
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  observed_at := pg_catalog.clock_timestamp();
  verified_factor := app_private.require_live_staff_identity(p_user_id, p_auth_session_id);
  IF (SELECT count(*) FROM app_private.staff_sessions AS s
    WHERE s.user_id = p_user_id AND s.revoked_at IS NULL
      AND s.absolute_expires_at > observed_at AND s.last_seen_at > observed_at - interval '30 minutes') >= 10 THEN
    RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'Private session limit reached';
  END IF;
  RETURN QUERY INSERT INTO app_private.staff_sessions AS s
    (handle_digest, user_id, auth_session_id, auth_factor_id, aal2, created_at, last_seen_at, absolute_expires_at)
    VALUES (p_handle_digest, p_user_id, p_auth_session_id, verified_factor, true,
      observed_at, observed_at, observed_at + interval '8 hours')
    RETURNING s.id, s.absolute_expires_at;
  INSERT INTO app_private.audit_events (actor_id, operation, target_id, outcome)
    VALUES (p_user_id, 'sessions.admit', p_user_id, 'committed');
END;
$function$;

CREATE FUNCTION app_private.record_staff_step_up(
  p_handle_digest text, p_user_id uuid, p_auth_session_id uuid,
  p_operation text, p_target_key text, p_purpose text,
  p_challenge_id uuid, p_factor_id uuid
)
RETURNS timestamptz LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  observed_at timestamptz;
  verified_at timestamptz;
  expires_at timestamptz;
  private_session app_private.staff_sessions;
  policy app_private.staff_operation_policies;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  PERFORM 1 FROM app_private.staff_sessions AS s WHERE s.handle_digest = p_handle_digest FOR UPDATE;
  observed_at := pg_catalog.clock_timestamp();
  private_session := app_private.require_live_staff_session(p_handle_digest, p_user_id, p_auth_session_id);
  SELECT p.* INTO policy FROM app_private.staff_operation_policies AS p
    WHERE p.operation = p_operation AND p.purpose = p_purpose AND p.requires_step_up;
  IF NOT FOUND OR p_challenge_id IS NULL OR p_factor_id IS DISTINCT FROM private_session.auth_factor_id THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bound fresh verification is required';
  END IF;
  PERFORM app_private.validate_staff_operation_target(policy, p_target_key, p_user_id);
  -- Exact challenge, not the latest factor-wide timestamp. The trusted BFF must
  -- also verify this challenge's returned signed session matches the requesting
  -- identity/session/operation/target. Hosted MFA provenance remains a gate.
  SELECT c.verified_at INTO verified_at FROM app_auth_bridge.mfa_challenges AS c
    WHERE c.id = p_challenge_id AND c.factor_id = p_factor_id
      AND c.verified_at <= observed_at AND c.verified_at > observed_at - interval '60 seconds';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bound fresh verification is required';
  END IF;
  expires_at := verified_at + interval '5 minutes';
  INSERT INTO app_private.staff_mfa_verifications
    (challenge_id, session_digest, user_id, auth_session_id, factor_id, operation, target_key, verified_at, expires_at)
    VALUES (p_challenge_id, p_handle_digest, p_user_id, p_auth_session_id, p_factor_id,
      p_operation, p_target_key, verified_at, expires_at);
  INSERT INTO app_private.step_up_grants AS g
    (session_digest, operation, target_key, challenge_id, verified_at, expires_at)
    VALUES (p_handle_digest, p_operation, p_target_key, p_challenge_id, verified_at, expires_at)
    ON CONFLICT (session_digest, operation, target_key) DO UPDATE
      SET challenge_id = EXCLUDED.challenge_id, verified_at = EXCLUDED.verified_at,
        expires_at = EXCLUDED.expires_at, consumed_at = NULL, revoked_at = NULL;
  INSERT INTO app_private.audit_events (actor_id, operation, target_id, outcome, safe_details)
    VALUES (p_user_id, 'sessions.step_up', p_user_id, 'committed', pg_catalog.jsonb_build_object('for_operation', p_operation));
  RETURN expires_at;
END;
$function$;

CREATE FUNCTION app_private.begin_staff_operation(
  p_handle_digest text, p_user_id uuid, p_auth_session_id uuid,
  p_operation text, p_target_key text, p_purpose text, p_correlation_id uuid
)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  observed_at timestamptz;
  private_session app_private.staff_sessions;
  policy app_private.staff_operation_policies;
  verification_id uuid;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  IF EXISTS (SELECT 1 FROM app_private.operation_contexts AS c WHERE c.backend_pid = pg_catalog.pg_backend_pid())
    OR EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r
      WHERE r.transaction_id = pg_catalog.pg_current_xact_id()::text::bigint)
    OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Private operation context is unavailable';
  END IF;
  -- A reused backend can discard only its own previous-transaction marker.
  -- Removing this transaction's marker would permit a second bind after finish.
  DELETE FROM app_private.staff_operation_receipts AS r
    WHERE r.backend_pid = pg_catalog.pg_backend_pid()
      AND r.transaction_id <> pg_catalog.pg_current_xact_id()::text::bigint;
  PERFORM 1 FROM app_private.staff_sessions AS s WHERE s.handle_digest = p_handle_digest FOR UPDATE;
  observed_at := pg_catalog.clock_timestamp();
  private_session := app_private.require_live_staff_session(p_handle_digest, p_user_id, p_auth_session_id);
  SELECT p.* INTO policy FROM app_private.staff_operation_policies AS p
    WHERE p.operation = p_operation AND p.purpose = p_purpose;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Unknown private operation';
  END IF;
  PERFORM app_private.validate_staff_operation_target(policy, p_target_key, p_user_id);
  IF policy.requires_step_up THEN
    UPDATE app_private.step_up_grants AS g SET consumed_at = observed_at
      FROM app_private.staff_mfa_verifications AS v
      WHERE g.session_digest = p_handle_digest AND g.operation = p_operation AND g.target_key = p_target_key
        AND g.challenge_id = v.challenge_id AND g.consumed_at IS NULL AND g.revoked_at IS NULL
        AND g.verified_at <= observed_at AND g.expires_at > observed_at
        AND v.session_digest = p_handle_digest AND v.user_id = p_user_id AND v.auth_session_id = p_auth_session_id
        AND v.factor_id = private_session.auth_factor_id AND v.operation = p_operation AND v.target_key = p_target_key
        AND v.verified_at = g.verified_at AND v.expires_at = g.expires_at
      RETURNING g.challenge_id INTO verification_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bound fresh verification is required';
    END IF;
  END IF;
  UPDATE app_private.staff_sessions AS s SET last_seen_at = observed_at WHERE s.handle_digest = p_handle_digest;
  INSERT INTO app_private.staff_operation_receipts (transaction_id, backend_pid, created_at)
    VALUES (pg_catalog.pg_current_xact_id()::text::bigint, pg_catalog.pg_backend_pid(), observed_at);
  INSERT INTO app_private.operation_contexts
    (transaction_id, backend_pid, session_digest, user_id, operation, target_key, purpose,
      challenge_id, correlation_id, created_at)
    VALUES (pg_catalog.pg_current_xact_id()::text::bigint, pg_catalog.pg_backend_pid(),
      p_handle_digest, p_user_id, p_operation, p_target_key, p_purpose, verification_id, p_correlation_id, observed_at);
END;
$function$;

CREATE FUNCTION app_private.require_staff_context()
RETURNS app_private.operation_contexts LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  context app_private.operation_contexts;
  private_session app_private.staff_sessions;
  policy app_private.staff_operation_policies;
  observed_at timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT c.* INTO context FROM app_private.operation_contexts AS c
    WHERE c.transaction_id = pg_catalog.pg_current_xact_id()::text::bigint
      AND c.backend_pid = pg_catalog.pg_backend_pid();
  IF NOT FOUND OR context.created_at > observed_at OR context.created_at <= observed_at - interval '30 seconds'
    OR NOT EXISTS (SELECT 1 FROM app_private.staff_operation_receipts AS r
      WHERE r.transaction_id = context.transaction_id AND r.backend_pid = context.backend_pid
        AND r.created_at = context.created_at AND r.finished_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verified private operation context is required';
  END IF;
  SELECT s.* INTO private_session FROM app_private.staff_sessions AS s WHERE s.handle_digest = context.session_digest;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verified private operation context is required';
  END IF;
  private_session := app_private.require_live_staff_session(context.session_digest, context.user_id, private_session.auth_session_id);
  SELECT p.* INTO policy FROM app_private.staff_operation_policies AS p
    WHERE p.operation = context.operation AND p.purpose = context.purpose;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Verified private operation context is required';
  END IF;
  PERFORM app_private.validate_staff_operation_target(policy, context.target_key, context.user_id);
  IF policy.requires_step_up AND NOT EXISTS (
    SELECT 1 FROM app_private.step_up_grants AS g
      JOIN app_private.staff_mfa_verifications AS v ON v.challenge_id = g.challenge_id
    WHERE g.session_digest = context.session_digest AND g.operation = context.operation AND g.target_key = context.target_key
      AND g.challenge_id = context.challenge_id AND g.consumed_at = context.created_at AND g.revoked_at IS NULL
      AND g.verified_at <= observed_at AND g.expires_at > observed_at
      AND v.session_digest = context.session_digest AND v.user_id = context.user_id
      AND v.auth_session_id = private_session.auth_session_id AND v.factor_id = private_session.auth_factor_id
      AND v.operation = context.operation AND v.target_key = context.target_key
      AND v.verified_at = g.verified_at AND v.expires_at = g.expires_at
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bound fresh verification is required';
  END IF;
  RETURN context;
END;
$function$;

CREATE FUNCTION app_private.verified_staff_id()
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE context app_private.operation_contexts;
BEGIN
  context := app_private.require_staff_context();
  RETURN context.user_id;
END;
$function$;
CREATE FUNCTION app_private.verified_aal2()
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  PERFORM app_private.require_staff_context();
  RETURN true;
END;
$function$;
CREATE FUNCTION app_private.is_superuser()
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE actor uuid := app_private.verified_staff_id();
BEGIN
  RETURN EXISTS (SELECT 1 FROM app_private.profiles AS p
    JOIN app_private.permanent_owner AS o ON o.owner_id = p.id
    WHERE p.id = actor AND p.is_active AND p.role = 'superuser' AND p.membership_kind = 'cofounder');
END;
$function$;
CREATE FUNCTION app_private.is_cofounder()
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE actor uuid := app_private.verified_staff_id();
BEGIN
  RETURN EXISTS (SELECT 1 FROM app_private.profiles AS p
    WHERE p.id = actor AND p.is_active AND p.membership_kind = 'cofounder');
END;
$function$;
CREATE FUNCTION app_private.can_edit(p_section text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE actor uuid;
BEGIN
  IF p_section IS NULL OR p_section NOT IN (
    'site_content','media','courses','portfolio','faq_testimonials','team_page','inquiries','billing','customers'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown private section';
  END IF;
  actor := app_private.verified_staff_id();
  RETURN EXISTS (SELECT 1 FROM app_private.profiles AS p WHERE p.id = actor AND p.is_active
    AND (p.membership_kind = 'cofounder' OR (p.membership_kind = 'staff' AND p.role = 'editor' AND EXISTS (
      SELECT 1 FROM app_private.member_permissions AS m WHERE m.user_id = p.id AND m.section = p_section
    ))));
END;
$function$;

CREATE FUNCTION app_private.can_manage_membership(p_target_kind text, p_operation text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  context app_private.operation_contexts;
  persisted_kind app_private.membership_kind;
  persisted_role app_private.app_role;
  target_user uuid;
  invitation_kind app_private.membership_kind;
BEGIN
  IF p_target_kind IS NULL OR p_target_kind NOT IN ('staff','cofounder') OR p_operation IS NULL
    OR p_operation NOT IN ('invite','resend','revoke_invitation','update','permissions','deactivate','remove','reclassify') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unknown membership operation or classification';
  END IF;
  context := app_private.require_staff_context();
  IF context.operation <> 'members.' || p_operation OR context.purpose <> 'membership'
    OR NOT app_private.is_cofounder() THEN
    RETURN false;
  END IF;
  IF p_operation IN ('invite','resend','revoke_invitation') THEN
    SELECT i.target_kind, i.intended_user_id INTO invitation_kind, target_user
      FROM app_private.staff_invitations AS i WHERE i.id = context.target_key::uuid;
    IF p_operation <> 'invite' AND NOT FOUND THEN RETURN false; END IF;
    IF invitation_kind IS NOT NULL AND invitation_kind::text <> p_target_kind THEN RETURN false; END IF;
  ELSE
    target_user := context.target_key::uuid;
  END IF;
  SELECT p.membership_kind, p.role INTO persisted_kind, persisted_role
    FROM app_private.profiles AS p WHERE p.id = target_user;
  IF EXISTS (SELECT 1 FROM app_private.permanent_owner AS o WHERE o.owner_id = target_user)
    OR persisted_role = 'superuser' THEN RETURN false; END IF;
  IF p_operation NOT IN ('invite','resend','revoke_invitation','reclassify')
    AND (persisted_kind IS NULL OR persisted_kind::text <> p_target_kind) THEN RETURN false; END IF;
  -- Both persisted AND proposed classifications contribute authority. A staff
  -- operation cannot silently turn an existing founder into an ordinary editor.
  IF p_target_kind = 'cofounder' OR persisted_kind = 'cofounder' OR invitation_kind = 'cofounder' THEN
    RETURN app_private.is_superuser();
  END IF;
  RETURN true;
END;
$function$;

CREATE FUNCTION app_private.consume_staff_operation(p_operation text, p_purpose text)
RETURNS app_private.operation_contexts LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  context app_private.operation_contexts;
BEGIN
  context := app_private.require_staff_context();
  IF p_operation IS NULL OR p_purpose IS NULL OR context.operation <> p_operation OR context.purpose <> p_purpose THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Fixed private operation is required';
  END IF;
  UPDATE app_private.staff_operation_receipts AS r SET consumed_at = pg_catalog.clock_timestamp()
    WHERE r.transaction_id = context.transaction_id AND r.backend_pid = context.backend_pid
      AND r.created_at = context.created_at AND r.consumed_at IS NULL AND r.finished_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Private operation was already consumed';
  END IF;
  RETURN context;
END;
$function$;

CREATE FUNCTION app_private.finish_staff_operation()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  -- No live-session check here: a successful self-revocation must still clear
  -- its context. The surviving receipt grants no authority or second bind.
  UPDATE app_private.staff_operation_receipts AS r SET finished_at = pg_catalog.clock_timestamp()
    WHERE r.transaction_id = pg_catalog.pg_current_xact_id()::text::bigint
      AND r.backend_pid = pg_catalog.pg_backend_pid() AND r.consumed_at IS NOT NULL AND r.finished_at IS NULL
      AND EXISTS (SELECT 1 FROM app_private.operation_contexts AS c
        WHERE c.transaction_id = r.transaction_id AND c.backend_pid = r.backend_pid AND c.created_at = r.created_at);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Consumed private operation context is required';
  END IF;
  DELETE FROM app_private.operation_contexts AS c
    WHERE c.transaction_id = pg_catalog.pg_current_xact_id()::text::bigint
      AND c.backend_pid = pg_catalog.pg_backend_pid();
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Private operation context is unavailable';
  END IF;
END;
$function$;
CREATE FUNCTION app_private.reject_committed_staff_context()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app_private.operation_contexts AS c WHERE c.transaction_id = NEW.transaction_id) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Private operation context cannot survive commit';
  END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER staff_context_must_clear
  AFTER INSERT OR UPDATE ON app_private.operation_contexts DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app_private.reject_committed_staff_context();

REVOKE EXECUTE ON FUNCTION
  app_private.require_live_staff_identity(uuid,uuid,uuid),
  app_private.require_live_staff_session(text,uuid,uuid),
  app_private.validate_staff_operation_target(app_private.staff_operation_policies,text,uuid),
  app_private.admit_staff_session(text,uuid,uuid),
  app_private.record_staff_step_up(text,uuid,uuid,text,text,text,uuid,uuid),
  app_private.begin_staff_operation(text,uuid,uuid,text,text,text,uuid),
  app_private.require_staff_context(), app_private.verified_staff_id(), app_private.verified_aal2(),
  app_private.is_superuser(), app_private.is_cofounder(), app_private.can_edit(text),
  app_private.can_manage_membership(text,text), app_private.consume_staff_operation(text,text),
  app_private.finish_staff_operation(), app_private.reject_committed_staff_context()
  FROM PUBLIC, anon, authenticated, service_role, stratum_admin, stratum_ingest,
    stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;
-- Explicit runtime grants are in permissions/0002_staff_operations.sql, after
-- the fixed operations migration. Internal validators have no runtime grants.
-- Install the three native Auth references with the operator's effective rights,
-- never by redelegating Auth privileges or transferring private table ownership.
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
DO $inherit$
BEGIN
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I', session_user, session_user);
END;
$inherit$;
SELECT app_auth_bridge.require_install_context(true);
ALTER TABLE app_private.staff_auth_session_revocations ADD CONSTRAINT staff_auth_session_revocations_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.staff_identity_revocations ADD CONSTRAINT staff_identity_revocations_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.staff_mfa_verifications ADD CONSTRAINT staff_mfa_verifications_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
DO $restore$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_constraint AS c
      JOIN pg_catalog.pg_class AS t ON t.oid = c.conrelid
      JOIN pg_catalog.pg_namespace AS n ON n.oid = t.relnamespace
      WHERE n.nspname = 'app_private' AND c.contype = 'f'
        AND c.confrelid = 'auth.users'::regclass AND c.convalidated
        AND NOT c.condeferrable AND c.confdeltype = 'r' AND c.confupdtype = 'a'
        AND t.relowner = 'stratum_migrator'::regrole::oid) <> 12 THEN
    RAISE EXCEPTION 'Staff authorization requires twelve validated native Auth FKs';
  END IF;
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT FALSE GRANTED BY %I', session_user, session_user);
END;
$restore$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
