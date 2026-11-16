-- Customer storage/authority. Authored 2026-11-08, NOT applied or verified.
-- Prerequisites: migrations 0001..0004, permissions/0004_customer_role.sql.
-- Empty legal/safeguarding records intentionally block onboarding. No invented approval.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;

ALTER TABLE app_private.consent_events DROP CONSTRAINT consent_events_purpose_check;
ALTER TABLE app_private.consent_events ADD CONSTRAINT consent_events_purpose_check
  CHECK (purpose IN ('marketing','analytics','child_photo','team_publication'));
CREATE INDEX customer_consent_latest ON app_private.consent_events(user_id,purpose,recorded_at DESC,id DESC);
CREATE TABLE app_private.customer_policies (
  version text PRIMARY KEY CHECK (length(version) BETWEEN 1 AND 80),
  notice text NOT NULL CHECK (length(notice) BETWEEN 1 AND 8000),
  consent_notice_version text NOT NULL CHECK (length(consent_notice_version) BETWEEN 1 AND 80),
  terms_id uuid NOT NULL REFERENCES app_private.legal_documents(id) ON DELETE RESTRICT,
  privacy_id uuid NOT NULL REFERENCES app_private.legal_documents(id) ON DELETE RESTRICT,
  approved_reference text NOT NULL CHECK (length(approved_reference) BETWEEN 1 AND 200),
  -- This bounded account flow does not collect/process a child's identity or guardian evidence.
  eligibility_mode text NOT NULL CHECK (eligibility_mode = 'reviewed_adult_self'),
  effective_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(effective_at)),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retired_at timestamptz CHECK (retired_at IS NULL OR retired_at >= effective_at)
);
CREATE UNIQUE INDEX one_current_customer_policy ON app_private.customer_policies((true)) WHERE retired_at IS NULL;
CREATE TABLE app_private.customer_eligibility (
  user_id uuid PRIMARY KEY,
  policy_version text NOT NULL REFERENCES app_private.customer_policies(version) ON DELETE RESTRICT,
  basis text NOT NULL CHECK (basis = 'reviewed_adult_self'),
  approved_reference text NOT NULL CHECK (length(approved_reference) BETWEEN 1 AND 200),
  verified_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(verified_at)),
  expires_at timestamptz NOT NULL CHECK (pg_catalog.isfinite(expires_at) AND expires_at > verified_at),
  revoked_at timestamptz CHECK (revoked_at IS NULL OR revoked_at >= verified_at)
);
-- Operator-reviewed identity-bound eligibility is required in addition to a declaration.
-- Native user evidence remains linked by customers/acceptances; no Auth/session deletion cascades.
CREATE TABLE app_private.customer_session_denials (
  user_id uuid NOT NULL, session_id uuid NOT NULL,
  denied_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY(user_id,session_id)
);
CREATE TABLE app_private.customer_identity_denials (
  user_id uuid PRIMARY KEY, issued_through timestamptz NOT NULL CHECK (pg_catalog.isfinite(issued_through)),
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (issued_through <= recorded_at)
);
CREATE TABLE app_private.customer_requests (
  user_id uuid NOT NULL, request_id uuid NOT NULL,
  operation text NOT NULL, digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  result jsonb, recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY(user_id,request_id), CHECK (result IS NULL OR result = pg_catalog.jsonb_build_object('state','committed','operation',operation))
);
CREATE TABLE app_private.customer_rights_requests (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  request_type text NOT NULL CHECK (request_type IN ('access','correction','export','delete')),
  message text NOT NULL CHECK (length(message) BETWEEN 10 AND 4000),
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received','reviewing','completed','declined')),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE TABLE app_private.customer_operation_contexts (
  backend_pid integer PRIMARY KEY, transaction_id xid8 NOT NULL,
  user_id uuid NOT NULL, session_id uuid NOT NULL, verified_email text NOT NULL,
  expires_at timestamptz NOT NULL, operation text NOT NULL,
  request_id uuid, digest text,
  CHECK ((operation = 'read' AND request_id IS NULL AND digest IS NULL)
    OR (operation IN ('onboard','profile','accept_terms','consent','support','rights','revoke_all')
      AND request_id IS NOT NULL AND digest ~ '^[a-f0-9]{64}$'))
);

CREATE FUNCTION app_private.customer_no_history_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
BEGIN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'History is append only'; END;
$function$;
CREATE TRIGGER customer_consent_append_only BEFORE UPDATE OR DELETE ON app_private.consent_events
FOR EACH ROW EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE TRIGGER customer_acceptance_append_only BEFORE UPDATE OR DELETE ON app_private.legal_acceptances
FOR EACH ROW EXECUTE FUNCTION app_private.customer_no_history_mutation();
CREATE FUNCTION app_private.customer_immutable_document()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Approved documents are immutable'; END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'retired_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'retired_at')
    OR OLD.retired_at IS NOT NULL OR NEW.retired_at IS NULL OR NEW.retired_at < pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Approved documents are immutable';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER legal_document_immutable BEFORE UPDATE OR DELETE ON app_private.legal_documents
FOR EACH ROW EXECUTE FUNCTION app_private.customer_immutable_document();
CREATE TRIGGER customer_policy_immutable BEFORE UPDATE OR DELETE ON app_private.customer_policies
FOR EACH ROW EXECUTE FUNCTION app_private.customer_immutable_document();

CREATE FUNCTION app_private.customer_commit_boundary()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app_private.customer_operation_contexts WHERE backend_pid = pg_catalog.pg_backend_pid())
    OR EXISTS (SELECT 1 FROM app_private.customer_requests WHERE result IS NULL) THEN
    RAISE EXCEPTION 'Customer context or incomplete request cannot survive commit';
  END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER customer_context_clear AFTER INSERT OR UPDATE ON app_private.customer_operation_contexts
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.customer_commit_boundary();
CREATE CONSTRAINT TRIGGER customer_request_complete AFTER INSERT OR UPDATE ON app_private.customer_requests
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.customer_commit_boundary();

CREATE FUNCTION app_private.require_live_customer(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE observed timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_user IS NULL OR p_session IS NULL OR p_email IS NULL OR p_expiry IS NULL
    OR NOT pg_catalog.isfinite(p_expiry) OR p_expiry <= observed OR p_expiry > observed + interval '1 hour'
    OR NOT EXISTS (
      SELECT 1 FROM app_auth_bridge.users u JOIN app_auth_bridge.sessions s ON s.user_id = u.id
      WHERE u.id = p_user AND s.id = p_session AND u.email = p_email
        AND length(u.email) BETWEEN 3 AND 320 AND u.email = btrim(u.email)
        AND u.email_confirmed_at IS NOT NULL AND pg_catalog.isfinite(u.email_confirmed_at) AND u.email_confirmed_at <= observed
        AND (u.banned_until IS NULL OR u.banned_until <= observed)
        AND s.aal IN ('aal1','aal2') AND s.created_at IS NOT NULL AND pg_catalog.isfinite(s.created_at) AND s.created_at <= observed
        AND (s.not_after IS NULL OR s.not_after > observed)
        AND NOT EXISTS (SELECT 1 FROM app_private.customer_session_denials d WHERE d.user_id = u.id AND d.session_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM app_private.customer_identity_denials d WHERE d.user_id = u.id AND s.created_at <= d.issued_through)
    ) THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Customer identity unavailable'; END IF;
END;
$function$;

CREATE FUNCTION app_private.begin_customer_operation(p_user uuid,p_session uuid,p_email text,p_expiry timestamptz,p_operation text,p_request uuid,p_digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
BEGIN
  IF session_user = current_user OR NOT pg_catalog.pg_has_role(session_user,'stratum_customer','MEMBER')
    OR pg_catalog.current_setting('role') <> 'stratum_customer' THEN RAISE EXCEPTION 'Customer runtime required'; END IF;
  -- All owned transitions and identity denial are serialized before any row locks.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('customer:' || p_user::text, 0));
  PERFORM app_private.require_live_customer(p_user,p_session,p_email,p_expiry);
  INSERT INTO app_private.customer_operation_contexts VALUES
    (pg_catalog.pg_backend_pid(),pg_catalog.pg_current_xact_id(),p_user,p_session,p_email,p_expiry,p_operation,p_request,p_digest);
END;
$function$;
CREATE FUNCTION app_private.consume_customer_operation(p_operation text)
RETURNS app_private.customer_operation_contexts LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE context app_private.customer_operation_contexts;
BEGIN
  IF pg_catalog.current_setting('role') <> 'stratum_customer' OR session_user = current_user
    OR NOT pg_catalog.pg_has_role(session_user,'stratum_customer','MEMBER') THEN RAISE EXCEPTION 'Customer runtime required'; END IF;
  DELETE FROM app_private.customer_operation_contexts WHERE backend_pid = pg_catalog.pg_backend_pid()
    AND transaction_id = pg_catalog.pg_current_xact_id() AND operation = p_operation RETURNING * INTO context;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer operation binding unavailable'; END IF;
  PERFORM app_private.require_live_customer(context.user_id,context.session_id,context.verified_email,context.expires_at);
  RETURN context;
END;
$function$;
CREATE FUNCTION app_private.customer_claim_request(c app_private.customer_operation_contexts)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE previous app_private.customer_requests;
BEGIN
  INSERT INTO app_private.customer_requests(user_id,request_id,operation,digest)
    VALUES(c.user_id,c.request_id,c.operation,c.digest) ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  SELECT * INTO STRICT previous FROM app_private.customer_requests WHERE user_id = c.user_id AND request_id = c.request_id FOR UPDATE;
  IF previous.operation IS DISTINCT FROM c.operation OR previous.digest IS DISTINCT FROM c.digest OR previous.result IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'Customer request conflict';
  END IF;
  RETURN false;
END;
$function$;
CREATE FUNCTION app_private.customer_finish_request(c app_private.customer_operation_contexts)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE reply jsonb := pg_catalog.jsonb_build_object('state','committed','operation',c.operation);
BEGIN
  PERFORM app_private.require_live_customer(c.user_id,c.session_id,c.verified_email,c.expires_at);
  UPDATE app_private.customer_requests SET result = reply WHERE user_id = c.user_id AND request_id = c.request_id;
  INSERT INTO app_private.audit_events(actor_id,operation,target_id,outcome,correlation_id)
    VALUES(c.user_id,'customer.' || c.operation,c.user_id,'committed',c.request_id);
  RETURN reply;
END;
$function$;

DO $rls$
DECLARE item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['customer_policies','customer_eligibility','customer_session_denials','customer_identity_denials',
    'customer_requests','customer_rights_requests','customer_operation_contexts'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE app_private.%I ENABLE ROW LEVEL SECURITY',item);
    EXECUTE pg_catalog.format('REVOKE ALL ON app_private.%I FROM PUBLIC,anon,authenticated,service_role,stratum_customer',item);
  END LOOP;
END;
$rls$;
REVOKE ALL ON FUNCTION app_private.customer_no_history_mutation(),app_private.customer_immutable_document(),
  app_private.customer_commit_boundary(),app_private.require_live_customer(uuid,uuid,text,timestamptz),
  app_private.begin_customer_operation(uuid,uuid,text,timestamptz,text,uuid,text),app_private.consume_customer_operation(text),
  app_private.customer_claim_request(app_private.customer_operation_contexts),app_private.customer_finish_request(app_private.customer_operation_contexts)
  FROM PUBLIC,anon,authenticated,service_role,stratum_customer;
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
