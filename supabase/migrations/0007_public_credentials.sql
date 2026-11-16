-- Public credential claims: separate reviewed-extension candidate, not customer/staff grants.
-- Authored 2026-11-09, NOT applied or verified. After permissions/0006 and migrations/0001..0006.
-- Passwords/nonces never enter SQL. A committed claim is returned only on its first insertion.
-- Receipt replay cannot grant another dispatch. Provider work occurs AFTER acknowledged COMMIT.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

CREATE TABLE app_private.credential_attempts (
  user_id uuid NOT NULL,
  session_id uuid NOT NULL,
  request_id uuid NOT NULL,
  claim_id uuid NOT NULL UNIQUE DEFAULT pg_catalog.gen_random_uuid(),
  operation text NOT NULL CHECK (operation IN ('reauthenticate','password','recovery_password')),
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  identity_expires_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(identity_expires_at)),
  claimed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  dispatch_before timestamptz NOT NULL,
  evidence text CHECK (evidence IN ('not_dispatched','attempted_unknown','provider_acknowledged')),
  recorded_at timestamptz,
  PRIMARY KEY (user_id, request_id),
  CHECK (dispatch_before > claimed_at AND dispatch_before <= claimed_at + interval '45 seconds'),
  CHECK (dispatch_before <= identity_expires_at),
  CHECK ((evidence IS NULL) = (recorded_at IS NULL))
);
-- Unknown/unrecorded password mutations remain blocked, even after claim expiry.
-- No runtime reset/reconciliation grant. An operator-reviewed reconciliation extension is separate.
CREATE UNIQUE INDEX one_unsettled_password_attempt ON app_private.credential_attempts(user_id)
  WHERE operation IN ('password','recovery_password') AND (evidence IS NULL OR evidence = 'attempted_unknown');
ALTER TABLE app_private.credential_attempts ENABLE ROW LEVEL SECURITY;

-- Immutable claim fields; exactly one evidence transition, never an evidence reset.
CREATE FUNCTION app_private.credential_preserve_history()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Credential history is retained';
  END IF;
  IF OLD.evidence IS NOT NULL OR NEW.evidence IS NULL OR NEW.recorded_at IS NULL
    OR NEW.recorded_at < OLD.claimed_at
    OR (pg_catalog.to_jsonb(NEW) - ARRAY['evidence','recorded_at'])
      IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - ARRAY['evidence','recorded_at']) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Credential history is retained';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER credential_history_retained BEFORE UPDATE OR DELETE ON app_private.credential_attempts
  FOR EACH ROW EXECUTE FUNCTION app_private.credential_preserve_history();
CREATE TRIGGER credential_history_no_truncate BEFORE TRUNCATE ON app_private.credential_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE TRIGGER audit_history_append_only BEFORE UPDATE OR DELETE ON app_private.audit_events
  FOR EACH ROW EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE TRIGGER audit_history_no_truncate BEFORE TRUNCATE ON app_private.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION app_private.customer_no_history_mutation();

CREATE FUNCTION app_private.credential_require_runtime()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
BEGIN
  IF pg_catalog.current_setting('role') <> 'stratum_credentials' OR session_user = current_user
    OR NOT pg_catalog.pg_has_role(session_user,'stratum_credentials','MEMBER') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Credential authority unavailable';
  END IF;
END;
$function$;

CREATE FUNCTION app_private.claim_public_credential(p_user uuid, p_session uuid, p_email text,
  p_expiry timestamptz, p_command text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE command jsonb := p_command::jsonb; v_operation text; v_request_id uuid;
  digest text; attempt app_private.credential_attempts; observed timestamptz;
BEGIN
  PERFORM app_private.credential_require_runtime();
  IF command IS NULL OR pg_catalog.octet_length(p_command) > 1024
    OR pg_catalog.jsonb_typeof(command) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Credential request unavailable';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(command)) <> 2
    OR NOT command ?& ARRAY['kind','requestId']
    OR pg_catalog.jsonb_typeof(command->'kind') IS DISTINCT FROM 'string'
    OR pg_catalog.jsonb_typeof(command->'requestId') IS DISTINCT FROM 'string'
    OR (command->>'requestId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Credential request unavailable';
  END IF;
  v_operation := command->>'kind'; v_request_id := (command->>'requestId')::uuid;
  IF v_operation NOT IN ('reauthenticate','password','recovery_password') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Credential request unavailable';
  END IF;
  -- Same order as private authority, then customer authority; no Auth/provider network under locks.
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('customer:' || p_user::text,0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  observed := pg_catalog.clock_timestamp();
  -- No staff/owner or factor-bearing recovery through the public credential surface.
  IF EXISTS (SELECT 1 FROM app_private.profiles WHERE id = p_user)
    OR EXISTS (SELECT 1 FROM app_private.permanent_owner WHERE owner_id = p_user)
    OR EXISTS (SELECT 1 FROM app_auth_bridge.mfa_factors WHERE user_id = p_user)
    OR NOT EXISTS (SELECT 1 FROM app_auth_bridge.sessions
      WHERE id = p_session AND user_id = p_user AND aal = 'aal1' AND factor_id IS NULL)
    OR EXISTS (SELECT 1 FROM app_private.staff_auth_session_revocations
      WHERE user_id = p_user AND auth_session_id = p_session)
    OR EXISTS (SELECT 1 FROM app_private.staff_identity_revocations d
      JOIN app_auth_bridge.sessions s ON s.user_id = d.user_id
      WHERE d.user_id = p_user AND s.id = p_session AND s.created_at <= d.auth_sessions_issued_through)
    OR EXISTS (SELECT 1 FROM app_private.credential_attempts a WHERE a.user_id = p_user AND a.request_id = v_request_id)
    OR (v_operation <> 'reauthenticate' AND EXISTS (SELECT 1 FROM app_private.credential_attempts a
      WHERE a.user_id = p_user AND a.operation IN ('password','recovery_password') AND (a.evidence IS NULL OR a.evidence = 'attempted_unknown'))) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Credential request conflict';
  END IF;
  digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(command::text,'UTF8')),'hex');
  INSERT INTO app_private.credential_attempts(user_id,session_id,request_id,operation,request_digest,
    identity_expires_at,claimed_at,dispatch_before)
    VALUES(p_user,p_session,v_request_id,v_operation,digest,p_expiry,observed,
      LEAST(p_expiry,observed + interval '45 seconds')) RETURNING * INTO attempt;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,correlation_id,safe_details)
    VALUES(p_user,'credentials.' || v_operation,p_user,'committed',v_request_id,
      pg_catalog.jsonb_build_object('phase','dispatch_claim','sessionDenial',v_operation <> 'reauthenticate'));
  IF v_operation <> 'reauthenticate' THEN
    -- Inclusive original-session cutoff: refreshed JWT iat cannot resurrect an old session.
    INSERT INTO app_private.customer_identity_denials AS d(user_id,issued_through,generation,recorded_at)
      VALUES(p_user,observed,1,observed) ON CONFLICT(user_id) DO UPDATE
      SET issued_through = GREATEST(d.issued_through,EXCLUDED.issued_through),
        generation = d.generation + 1, recorded_at = GREATEST(d.recorded_at,EXCLUDED.recorded_at);
    INSERT INTO app_private.customer_session_denials(user_id,session_id)
      VALUES(p_user,p_session) ON CONFLICT DO NOTHING;
  END IF;
  RETURN pg_catalog.jsonb_build_object('state','claimed','operation',v_operation,'requestId',v_request_id,
    'claimId',attempt.claim_id,'dispatchBefore',pg_catalog.floor(EXTRACT(epoch FROM attempt.dispatch_before)*1000)::bigint,
    'sessionDenial',CASE WHEN v_operation <> 'reauthenticate' THEN 'committed' ELSE 'not_required' END);
END;
$function$;

CREATE FUNCTION app_private.record_public_credential(p_user uuid,p_session uuid,p_expiry timestamptz,p_command text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE command jsonb := p_command::jsonb; attempt app_private.credential_attempts; observed timestamptz;
BEGIN
  PERFORM app_private.credential_require_runtime();
  IF command IS NULL OR pg_catalog.octet_length(p_command) > 1024
    OR pg_catalog.jsonb_typeof(command) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Credential receipt unavailable';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(command)) <> 5
    OR NOT command ?& ARRAY['kind','requestId','claimId','operation','evidence']
    OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_each(command) e WHERE pg_catalog.jsonb_typeof(e.value) IS DISTINCT FROM 'string')
    OR (command->>'kind') IS DISTINCT FROM 'receipt'
    OR (command->>'requestId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    OR (command->>'claimId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    OR command->>'operation' NOT IN ('reauthenticate','password','recovery_password')
    OR command->>'evidence' NOT IN ('not_dispatched','attempted_unknown','provider_acknowledged') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Credential receipt unavailable';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(1937011316,1);
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('customer:' || p_user::text,0));
  SELECT * INTO STRICT attempt FROM app_private.credential_attempts
    WHERE user_id = p_user AND session_id = p_session AND request_id = (command->>'requestId')::uuid
      AND claim_id = (command->>'claimId')::uuid AND operation = command->>'operation' FOR UPDATE;
  observed := pg_catalog.clock_timestamp();
  -- Narrow evidence-only capability after denial; NEVER another credential/session authorization.
  IF p_expiry IS DISTINCT FROM attempt.identity_expires_at OR p_expiry <= observed
    OR observed > attempt.claimed_at + interval '2 minutes' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Credential receipt unavailable';
  END IF;
  IF attempt.evidence IS NOT NULL THEN
    IF attempt.evidence IS DISTINCT FROM command->>'evidence' THEN
      RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Credential receipt conflict';
    END IF;
  ELSE
    UPDATE app_private.credential_attempts SET evidence = command->>'evidence',recorded_at = observed
      WHERE user_id = p_user AND request_id = attempt.request_id;
    INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,correlation_id,safe_details)
      VALUES(p_user,'credentials.receipt',p_user,'committed',attempt.request_id,
        pg_catalog.jsonb_build_object('operation',attempt.operation,'evidence',command->>'evidence'));
  END IF;
  RETURN pg_catalog.jsonb_build_object('state','recorded','operation',attempt.operation,'requestId',attempt.request_id);
END;
$function$;

-- Scope revocation to this extension; preserve separately approved existing projections.
REVOKE ALL ON TABLE app_private.credential_attempts FROM PUBLIC,anon,authenticated,service_role,
  stratum_customer,stratum_admin,stratum_credentials;
REVOKE ALL ON FUNCTION app_private.credential_preserve_history(), app_private.credential_require_runtime(),
  app_private.claim_public_credential(uuid,uuid,text,timestamptz,text),
  app_private.record_public_credential(uuid,uuid,timestamptz,text)
  FROM PUBLIC,anon,authenticated,service_role,stratum_customer,stratum_admin,stratum_credentials;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
