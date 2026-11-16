-- SYNTHETIC OWNER TEST SEEDS ONLY. NEVER APPLY TO SUPABASE/HOSTED DATABASES.
-- Requires the fresh-cluster fixture, role foundation, operator Auth bridge,
-- identity storage, owner guards and owner-function installer, in that order.
-- Names, UUIDs, documents and assent
-- below are deliberately fictitious. They are not a real owner ceremony.
DO $guard$
BEGIN
  IF session_user <> 'stratum_test_operator'
    OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet THEN
    RAISE EXCEPTION 'Synthetic seeds require the disposable loopback test operator';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM stratum_test_lab.marker WHERE synthetic_only) THEN
    RAISE EXCEPTION 'Synthetic fixture marker is missing';
  END IF;
END;
$guard$;
BEGIN;
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
  ('00000000-0000-4000-8000-000000000001', 'owner-a@stratum.test.invalid', clock_timestamp() - interval '1 day'),
  ('00000000-0000-4000-8000-000000000002', 'owner-b@stratum.test.invalid', clock_timestamp() - interval '1 day'),
  ('00000000-0000-4000-8000-000000000003', 'staff-c@stratum.test.invalid', clock_timestamp() - interval '1 day');
INSERT INTO auth.mfa_factors (id, user_id, factor_type, status)
  SELECT ('10000000-0000-4000-8000-' || right(id::text, 12))::uuid, id, 'totp', 'verified'
  FROM auth.users;
INSERT INTO auth.sessions (id, user_id, aal, factor_id, not_after)
  SELECT ('20000000-0000-4000-8000-' || right(id::text, 12))::uuid, id, 'aal2',
    ('10000000-0000-4000-8000-' || right(id::text, 12))::uuid, clock_timestamp() + interval '1 hour'
  FROM auth.users;
INSERT INTO app_private.legal_documents
  (id, audience, kind, version, title, body, content_digest, effective_at, approved_reference, created_at)
  SELECT ('30000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
    audience::app_private.legal_audience, kind::app_private.legal_kind,
    'synthetic-v1', 'SYNTHETIC TEST DOCUMENT', body,
    encode(sha256(convert_to(body, 'UTF8')), 'hex'), clock_timestamp() - interval '2 hours',
    'SYNTHETIC-NOT-LEGAL-APPROVAL', clock_timestamp() - interval '2 hours'
  FROM (VALUES
    (1, 'staff', 'terms', 'Synthetic staff terms. Not approved legal content.'),
    (2, 'staff', 'privacy', 'Synthetic staff privacy notice. Not approved legal content.'),
    (3, 'customer', 'terms', 'Synthetic customer terms. Not approved legal content.'),
    (4, 'customer', 'privacy', 'Synthetic customer privacy notice. Not approved legal content.')
  ) AS documents(n, audience, kind, body);
INSERT INTO app_private.legal_acceptances (user_id, document_id, acceptance_kind, accepted_at)
  SELECT u.id, d.id, CASE WHEN d.kind = 'terms' THEN 'terms' ELSE 'privacy_acknowledgement' END,
    clock_timestamp() - interval '1 hour'
  FROM auth.users AS u CROSS JOIN app_private.legal_documents AS d;
INSERT INTO app_private.profiles
  (id, public_profile_id, email, full_name, display_title, skills, show_on_team_page, created_at)
  VALUES ('00000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001',
    'previous-profile@stratum.test.invalid', 'Existing synthetic profile', 'Synthetic title',
    ARRAY['Synthetic skill'], true, clock_timestamp() - interval '1 day'),
  ('00000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000003',
    'staff-c@stratum.test.invalid', 'Synthetic staff profile', '', '{}', false,
    clock_timestamp() - interval '1 day');
INSERT INTO app_private.customers (id, email, full_name, account_type, is_test)
  VALUES ('00000000-0000-4000-8000-000000000001', 'owner-a@stratum.test.invalid',
    'Existing synthetic customer', 'client', true);
INSERT INTO app_private.consent_events (user_id, purpose, notice_version, granted)
  VALUES ('00000000-0000-4000-8000-000000000001', 'team_publication', 'synthetic-notice-v1', true);
-- One statement timestamp keeps the synthetic lifetime exactly eight hours.
-- Separate clock_timestamp() defaults can cross a clock tick and violate the bound.
INSERT INTO app_private.staff_sessions
  (handle_digest, user_id, auth_session_id, aal2, created_at, last_seen_at, absolute_expires_at)
  VALUES (repeat('a', 64), '00000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001', true,
    statement_timestamp(), statement_timestamp(), statement_timestamp() + interval '8 hours');

CREATE FUNCTION stratum_test_lab.assert_true(p_ok boolean, p_label text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
BEGIN
  IF p_ok IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002', MESSAGE = 'Synthetic assertion failed: ' || p_label;
  END IF;
END;
$function$;
CREATE FUNCTION stratum_test_lab.snapshot()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $function$
  SELECT jsonb_build_object(
    'profiles', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM app_private.profiles AS p),
    'registry', (SELECT jsonb_agg(to_jsonb(o)) FROM app_private.permanent_owner AS o),
    'bootstrap', (SELECT jsonb_agg(to_jsonb(b)) FROM app_private.bootstrap_state AS b),
    'contexts', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.transaction_id) FROM app_private.bootstrap_contexts AS c),
    'customers', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM app_private.customers AS c),
    'legal', (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.user_id, a.document_id) FROM app_private.legal_acceptances AS a),
    'consent', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM app_private.consent_events AS c),
    'sessions', (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.handle_digest) FROM app_private.staff_sessions AS s),
    'audit', (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM app_private.audit_events AS a),
    'auth_users', (SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM auth.users AS u),
    'auth_sessions', (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM auth.sessions AS s),
    'auth_factors', (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM auth.mfa_factors AS f),
    'auth_challenges', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM auth.mfa_challenges AS c),
    'legal_documents', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM app_private.legal_documents AS d),
    'invitations', (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM app_private.staff_invitations AS i),
    'permissions', (SELECT jsonb_agg(to_jsonb(p) ORDER BY to_jsonb(p)::text) FROM app_private.member_permissions AS p),
    'step_up', (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.session_digest, g.operation, g.target_key) FROM app_private.step_up_grants AS g),
    'operation_contexts', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.transaction_id) FROM app_private.operation_contexts AS c),
    'support', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM app_private.support_reports AS r)
  );
$function$;
CREATE FUNCTION stratum_test_lab.expect_sqlstate(p_label text, p_sql text, p_expected text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
DECLARE
  actual_state text;
  unexpectedly_succeeded boolean := false;
  before_state jsonb := stratum_test_lab.snapshot();
  before_role name := current_user;
BEGIN
  -- This dynamic executor exists ONLY in the synthetic lab, is never granted to
  -- application roles and must never be installed as an application operation.
  BEGIN
    EXECUTE p_sql;
    unexpectedly_succeeded := true;
    RAISE EXCEPTION USING ERRCODE = 'ST001', MESSAGE = 'Rollback unexpected test success';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS actual_state = RETURNED_SQLSTATE;
  END;
  IF unexpectedly_succeeded OR actual_state IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION USING ERRCODE = 'ST002',
      MESSAGE = format('Synthetic check %s expected %s, received %s', p_label, p_expected, actual_state);
  END IF;
  PERFORM stratum_test_lab.assert_true(current_user = before_role, p_label || ': role restored');
  PERFORM stratum_test_lab.assert_true(stratum_test_lab.snapshot() = before_state,
    p_label || ': no partial identity/history/audit change');
END;
$function$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA stratum_test_lab FROM PUBLIC, anon, authenticated,
  service_role, stratum_migrator, stratum_admin, stratum_ingest, stratum_payment,
  stratum_outbox, stratum_demo, stratum_bootstrap;
COMMIT;
