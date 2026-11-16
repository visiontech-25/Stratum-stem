-- M1 fixed private-session operations. PostgreSQL 16+.
-- Prerequisites: permissions/0001_roles.sql, permissions/0003_auth_bridge.sql,
-- migrations/0001_identity_storage.sql, migrations/0002_owner_guards.sql,
-- migrations/0003_staff_authorization.sql, in that order.
-- Local source authoring only; NOT applied, reviewed or verified. This migration
-- creates no LOGIN, hosted setting, real identity, owner ceremony or Auth client.
-- Signed/live identity and exact MFA provenance remain independent BFF gates.
BEGIN;
SET LOCAL ROLE stratum_migrator;
CREATE INDEX staff_session_history ON app_private.staff_sessions (user_id, created_at DESC, id DESC);

-- Internal denial writers: never granted to a runtime, browser or Data API role.
-- Their callers choose a fixed reason, authorize the exact identity/target and
-- require audit in the SAME transaction. Neither writer alters Auth users,
-- membership, legal history, publication consent or the permanent-owner registry.
CREATE FUNCTION app_private.write_staff_auth_session_revocation(
  p_user_id uuid, p_auth_session_id uuid, p_reason text, p_correlation_id uuid
)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  observed_at timestamptz;
  revoked_count integer;
BEGIN
  IF p_user_id IS NULL OR p_auth_session_id IS NULL OR p_correlation_id IS NULL
    OR p_reason IS NULL OR p_reason NOT IN ('logout','single_session','all_sessions','recovery','deactivation') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid private revocation';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  observed_at := pg_catalog.clock_timestamp();
  INSERT INTO app_private.staff_auth_session_revocations
    (user_id, auth_session_id, revoked_at, reason, correlation_id)
    VALUES (p_user_id, p_auth_session_id, observed_at, p_reason, p_correlation_id)
    ON CONFLICT (user_id, auth_session_id) DO NOTHING;
  -- Preserve the first denial even after Auth removes its session row. Repeated
  -- requests cannot replace its original time, reason or audit correlation.
  UPDATE app_private.staff_sessions AS s SET revoked_at = observed_at
    WHERE s.user_id = p_user_id AND s.auth_session_id = p_auth_session_id AND s.revoked_at IS NULL;
  GET DIAGNOSTICS revoked_count = ROW_COUNT;
  UPDATE app_private.step_up_grants AS g SET revoked_at = observed_at
    FROM app_private.staff_sessions AS s
    WHERE s.handle_digest = g.session_digest AND s.user_id = p_user_id
      AND s.auth_session_id = p_auth_session_id AND g.revoked_at IS NULL;
  -- Challenge/replay evidence and the one-handle admission fence are retained.
  RETURN revoked_count;
END;
$function$;

CREATE FUNCTION app_private.write_staff_identity_revocation(
  p_user_id uuid, p_reason text, p_correlation_id uuid
)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  observed_at timestamptz;
  revoked_count integer;
BEGIN
  IF p_user_id IS NULL OR p_correlation_id IS NULL OR p_reason IS NULL
    OR p_reason NOT IN ('all_sessions','recovery','deactivation') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid private revocation';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316, 1);
  observed_at := pg_catalog.clock_timestamp();
  INSERT INTO app_private.staff_identity_revocations AS r
    (user_id, auth_sessions_issued_through, generation, reason, correlation_id, recorded_at)
    VALUES (p_user_id, observed_at, 1, p_reason, p_correlation_id, observed_at)
    ON CONFLICT (user_id) DO UPDATE SET
      auth_sessions_issued_through = greatest(r.auth_sessions_issued_through, EXCLUDED.auth_sessions_issued_through),
      generation = r.generation + 1, reason = EXCLUDED.reason, correlation_id = EXCLUDED.correlation_id,
      recorded_at = greatest(r.recorded_at, EXCLUDED.recorded_at);
  -- Only server-observed time AFTER the shared authority lock establishes this
  -- inclusive fence. Caller timestamps and refreshed JWT iat are not inputs.
  -- A clock regression must not lower an existing cutoff or recorded timestamp.
  INSERT INTO app_private.staff_auth_session_revocations
    (user_id, auth_session_id, revoked_at, reason, correlation_id)
    SELECT p_user_id, s.auth_session_id, observed_at, p_reason, p_correlation_id
      FROM app_private.staff_sessions AS s WHERE s.user_id = p_user_id
      GROUP BY s.auth_session_id
    ON CONFLICT (user_id, auth_session_id) DO NOTHING;
  UPDATE app_private.staff_sessions AS s SET revoked_at = observed_at
    WHERE s.user_id = p_user_id AND s.revoked_at IS NULL;
  GET DIAGNOSTICS revoked_count = ROW_COUNT;
  UPDATE app_private.step_up_grants AS g SET revoked_at = observed_at
    FROM app_private.staff_sessions AS s
    WHERE s.handle_digest = g.session_digest AND s.user_id = p_user_id AND g.revoked_at IS NULL;
  -- The identity fence also covers old Auth sessions without a private handle.
  -- Recovery/deactivation handlers must call this writer only AFTER their own
  -- reviewed authorization; these reasons do not expose a runtime recovery API.
  RETURN revoked_count;
END;
$function$;

CREATE FUNCTION app_private.staff_list_sessions()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  context app_private.operation_contexts;
  observed_at timestamptz;
  current_session_id uuid;
  projection jsonb;
BEGIN
  context := app_private.consume_staff_operation('sessions.list', 'security');
  observed_at := pg_catalog.clock_timestamp();
  SELECT s.id INTO current_session_id FROM app_private.staff_sessions AS s
    WHERE s.handle_digest = context.session_digest AND s.user_id = context.user_id;
  -- A fixed 50-row history read bound is not a retention policy. Extra history
  -- is explicitly labelled, never silently represented as the complete list.
  WITH candidates AS (
    SELECT s.id, s.created_at, s.last_seen_at, s.absolute_expires_at, s.revoked_at,
      s.id = current_session_id AS is_current,
      CASE
        WHEN s.revoked_at IS NOT NULL OR r.auth_session_id IS NOT NULL
          OR a.created_at <= fence.auth_sessions_issued_through THEN 'revoked'
        WHEN s.absolute_expires_at <= observed_at OR a.not_after <= observed_at THEN 'expired'
        WHEN s.auth_factor_id IS NULL OR NOT s.aal2 OR a.id IS NULL OR a.aal::text IS DISTINCT FROM 'aal2'
          OR a.factor_id IS DISTINCT FROM s.auth_factor_id OR f.factor_type::text IS DISTINCT FROM 'totp'
          OR f.status::text IS DISTINCT FROM 'verified' OR a.created_at IS NULL
          OR NOT pg_catalog.isfinite(a.created_at) OR a.created_at > observed_at
          OR s.created_at > observed_at OR s.last_seen_at > observed_at THEN 'unavailable'
        WHEN s.last_seen_at <= observed_at - interval '30 minutes' THEN 'inactive'
        ELSE 'active'
      END AS state
    FROM app_private.staff_sessions AS s
      LEFT JOIN app_auth_bridge.sessions AS a ON a.id = s.auth_session_id AND a.user_id = s.user_id
      LEFT JOIN app_auth_bridge.mfa_factors AS f ON f.id = s.auth_factor_id AND f.user_id = s.user_id
      LEFT JOIN app_private.staff_auth_session_revocations AS r
        ON r.user_id = s.user_id AND r.auth_session_id = s.auth_session_id
      LEFT JOIN app_private.staff_identity_revocations AS fence ON fence.user_id = s.user_id
    WHERE s.user_id = context.user_id
    ORDER BY s.created_at DESC, s.id DESC LIMIT 51
  ), visible AS (
    SELECT * FROM candidates ORDER BY created_at DESC, id DESC LIMIT 50
  )
  SELECT pg_catalog.jsonb_build_object(
    'current_session_id', current_session_id,
    'sessions', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(v) ORDER BY v.created_at DESC, v.id DESC)
      FROM visible AS v), '[]'::jsonb),
    'more_available', (SELECT count(*) > 50 FROM candidates)
  ) INTO projection;
  INSERT INTO app_private.audit_events (actor_id, operation, target_id, outcome, correlation_id, recorded_at)
    VALUES (context.user_id, context.operation, context.user_id, 'committed', context.correlation_id, observed_at);
  PERFORM app_private.finish_staff_operation();
  RETURN projection;
END;
$function$;

CREATE FUNCTION app_private.staff_logout()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  context app_private.operation_contexts;
  private_session app_private.staff_sessions;
  revoked_count integer;
BEGIN
  context := app_private.consume_staff_operation('sessions.logout', 'security');
  SELECT s.* INTO private_session FROM app_private.staff_sessions AS s
    WHERE s.handle_digest = context.session_digest AND s.user_id = context.user_id;
  revoked_count := app_private.write_staff_auth_session_revocation(
    context.user_id, private_session.auth_session_id, 'logout', context.correlation_id);
  INSERT INTO app_private.audit_events (actor_id, operation, target_id, outcome, correlation_id, safe_details)
    VALUES (context.user_id, context.operation, private_session.id, 'revoked', context.correlation_id,
      pg_catalog.jsonb_build_object('revoked_sessions', revoked_count));
  PERFORM app_private.finish_staff_operation();
END;
$function$;

CREATE FUNCTION app_private.staff_revoke_session(p_session_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  context app_private.operation_contexts;
  target_session app_private.staff_sessions;
  revoked_count integer;
BEGIN
  context := app_private.consume_staff_operation('sessions.revoke', 'security');
  IF p_session_id IS NULL OR p_session_id::text <> context.target_key THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bound private session target is required';
  END IF;
  SELECT s.* INTO target_session FROM app_private.staff_sessions AS s
    WHERE s.id = p_session_id AND s.user_id = context.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Bound private session target is required';
  END IF;
  revoked_count := app_private.write_staff_auth_session_revocation(
    context.user_id, target_session.auth_session_id, 'single_session', context.correlation_id);
  INSERT INTO app_private.audit_events (actor_id, operation, target_id, outcome, correlation_id, safe_details)
    VALUES (context.user_id, context.operation, target_session.id, 'revoked', context.correlation_id,
      pg_catalog.jsonb_build_object('revoked_sessions', revoked_count));
  PERFORM app_private.finish_staff_operation();
END;
$function$;

CREATE FUNCTION app_private.staff_revoke_all_sessions()
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog
AS $function$
DECLARE
  context app_private.operation_contexts;
  revoked_count integer;
BEGIN
  context := app_private.consume_staff_operation('sessions.revoke_all', 'security');
  revoked_count := app_private.write_staff_identity_revocation(context.user_id, 'all_sessions', context.correlation_id);
  INSERT INTO app_private.audit_events (actor_id, operation, target_id, outcome, correlation_id, safe_details)
    VALUES (context.user_id, context.operation, context.user_id, 'revoked', context.correlation_id,
      pg_catalog.jsonb_build_object('revoked_sessions', revoked_count));
  PERFORM app_private.finish_staff_operation();
END;
$function$;

REVOKE EXECUTE ON FUNCTION
  app_private.write_staff_auth_session_revocation(uuid,uuid,text,uuid),
  app_private.write_staff_identity_revocation(uuid,text,uuid), app_private.staff_list_sessions(),
  app_private.staff_logout(), app_private.staff_revoke_session(uuid), app_private.staff_revoke_all_sessions()
  FROM PUBLIC, anon, authenticated, service_role, stratum_admin, stratum_ingest,
    stratum_payment, stratum_outbox, stratum_demo, stratum_bootstrap;
-- Fixed runtime execution is granted only by permissions/0002_staff_operations.sql.
-- BFF logout/recovery must additionally use supported Auth revocation, secure
-- cookie clearing and verified same-identity recovery. Provider calls are not
-- performed here and must never run while this transaction holds its lock.
COMMIT;
