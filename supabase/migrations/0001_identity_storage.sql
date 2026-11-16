-- M1 storage only. Runtime access is by the reviewed fixed operations, never table writes.
-- Fresh install after permissions/0003_auth_bridge.sql. LOCAL AUTHORING: NOT RUN.
-- Nine native Auth FKs are installed and validated by the operator before COMMIT.
BEGIN;
SELECT app_auth_bridge.require_install_context(false);
SET LOCAL ROLE stratum_migrator;
CREATE TYPE app_private.app_role AS ENUM ('superuser', 'editor', 'viewer');
CREATE TYPE app_private.membership_kind AS ENUM ('cofounder', 'staff');
CREATE TYPE app_private.invitation_state AS ENUM ('pending', 'accepted', 'revoked');
CREATE TYPE app_private.legal_audience AS ENUM ('customer', 'staff');
CREATE TYPE app_private.legal_kind AS ENUM ('terms', 'privacy');

CREATE TABLE app_private.profiles (
  id uuid PRIMARY KEY,
  public_profile_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  full_name text NOT NULL DEFAULT '' CHECK (length(full_name) <= 120),
  display_title text NOT NULL DEFAULT '' CHECK (length(display_title) <= 120),
  phone text CHECK (length(phone) <= 40),
  bio text NOT NULL DEFAULT '' CHECK (length(bio) <= 2000),
  photo_url text CHECK (length(photo_url) <= 2048),
  skills text[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 20),
  links jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(links) = 'object' AND octet_length(links::text) <= 8000),
  show_on_team_page boolean NOT NULL DEFAULT false,
  membership_kind app_private.membership_kind NOT NULL DEFAULT 'staff',
  role app_private.app_role NOT NULL DEFAULT 'viewer',
  is_active boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (membership_kind <> 'cofounder' OR role IN ('editor', 'superuser')),
  CHECK (role <> 'superuser' OR membership_kind = 'cofounder')
);
CREATE UNIQUE INDEX one_superuser ON app_private.profiles (role) WHERE role = 'superuser';
CREATE TABLE app_private.bootstrap_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  closed boolean NOT NULL DEFAULT false,
  closed_at timestamptz,
  CHECK (closed = (closed_at IS NOT NULL))
);
INSERT INTO app_private.bootstrap_state (singleton) VALUES (true);
CREATE TABLE app_private.bootstrap_contexts (
  transaction_id bigint PRIMARY KEY,
  backend_pid integer NOT NULL,
  owner_id uuid NOT NULL
);
CREATE TABLE app_private.permanent_owner (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  owner_id uuid NOT NULL UNIQUE REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  established_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE app_private.member_permissions (
  user_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  section text NOT NULL CHECK (section IN ('site_content','media','courses','portfolio',
    'faq_testimonials','team_page','inquiries','billing','customers')),
  PRIMARY KEY (user_id, section)
);
-- M10 projects/inventory/students are deliberately not active grants.
CREATE TABLE app_private.legal_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audience app_private.legal_audience NOT NULL,
  kind app_private.legal_kind NOT NULL,
  version text NOT NULL CHECK (length(version) BETWEEN 1 AND 80),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 100000),
  content_digest text NOT NULL CHECK (content_digest ~ '^[a-f0-9]{64}$'
    AND content_digest = encode(sha256(convert_to(body, 'UTF8')), 'hex')),
  effective_at timestamptz NOT NULL,
  approved_reference text NOT NULL CHECK (length(approved_reference) BETWEEN 1 AND 200),
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (audience, kind, version),
  CHECK (retired_at IS NULL OR retired_at >= effective_at)
);
CREATE UNIQUE INDEX one_current_legal_document ON app_private.legal_documents (audience, kind)
  WHERE retired_at IS NULL;
CREATE TABLE app_private.legal_acceptances (
  user_id uuid NOT NULL,
  document_id uuid NOT NULL REFERENCES app_private.legal_documents(id) ON DELETE RESTRICT,
  acceptance_kind text NOT NULL CHECK (acceptance_kind IN ('terms', 'privacy_acknowledgement')),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, document_id)
);
CREATE TABLE app_private.customers (
  id uuid PRIMARY KEY,
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 120),
  phone text CHECK (length(phone) <= 40),
  account_type text NOT NULL CHECK (account_type IN ('parent','student','client')),
  company_name text CHECK (length(company_name) <= 160),
  is_test boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (company_name IS NULL OR account_type = 'client')
);
CREATE TABLE app_private.consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('marketing','analytics','team_publication')),
  notice_version text NOT NULL CHECK (length(notice_version) BETWEEN 1 AND 80),
  granted boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX consent_latest ON app_private.consent_events (user_id,purpose,recorded_at DESC,id DESC);
CREATE TABLE app_private.staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[a-f0-9]{64}$'),
  intended_email text NOT NULL CHECK (length(intended_email) BETWEEN 3 AND 320 AND intended_email = lower(btrim(intended_email))),
  intended_user_id uuid,
  target_kind app_private.membership_kind NOT NULL,
  proposed_role app_private.app_role NOT NULL CHECK (proposed_role <> 'superuser'),
  proposed_sections text[] NOT NULL DEFAULT '{}' CHECK (cardinality(proposed_sections) <= 9 AND proposed_sections <@ ARRAY[
    'site_content','media','courses','portfolio','faq_testimonials','team_page','inquiries','billing','customers']::text[]),
  inviter_id uuid NOT NULL REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  state app_private.invitation_state NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  accepted_by uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  accepted_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '7 days'),
  CHECK (target_kind <> 'cofounder' OR (proposed_role = 'editor' AND cardinality(proposed_sections) = 0)),
  CHECK ((state = 'accepted') = (accepted_by IS NOT NULL AND accepted_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_pending_identity_invitation ON app_private.staff_invitations (intended_email) WHERE state = 'pending';
CREATE TABLE app_private.staff_sessions (
  handle_digest text PRIMARY KEY CHECK (handle_digest ~ '^[a-f0-9]{64}$'),
  user_id uuid NOT NULL,
  auth_session_id uuid NOT NULL,
  aal2 boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  absolute_expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '8 hours',
  revoked_at timestamptz,
  CHECK (absolute_expires_at <= created_at + interval '8 hours')
);
CREATE INDEX staff_sessions_identity ON app_private.staff_sessions (user_id) WHERE revoked_at IS NULL;
CREATE TABLE app_private.step_up_grants (
  session_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 80),
  target_key text NOT NULL CHECK (length(target_key) BETWEEN 1 AND 160),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes',
  consumed_at timestamptz,
  PRIMARY KEY (session_digest,operation,target_key),
  CHECK (expires_at <= verified_at + interval '5 minutes')
);
-- Never trust GUC/JWT identity settings for staff. Only the BFF role may call the binder.
-- Context is bound to a 64-bit transaction ID and backend process; rollback deletes its insert.
CREATE TABLE app_private.operation_contexts (
  transaction_id bigint PRIMARY KEY,
  backend_pid integer NOT NULL,
  session_digest text NOT NULL REFERENCES app_private.staff_sessions(handle_digest) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  operation text NOT NULL,
  target_key text NOT NULL,
  purpose text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE app_private.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid,
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 80),
  target_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('committed','denied','revoked')),
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  safe_details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(safe_details) = 'object' AND octet_length(safe_details::text) <= 4000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE app_private.support_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES app_private.customers(id) ON DELETE RESTRICT,
  category text NOT NULL CHECK (category IN ('account','service','billing','privacy','other')),
  message text NOT NULL CHECK (length(message) BETWEEN 10 AND 4000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved')),
  assigned_to uuid REFERENCES app_private.profiles(id) ON DELETE RESTRICT,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $storage$
DECLARE item record;
BEGIN
  FOR item IN SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'app_private' LOOP
    EXECUTE format('ALTER TABLE app_private.%I ENABLE ROW LEVEL SECURITY',item.tablename);
    EXECUTE format('REVOKE ALL ON TABLE app_private.%I FROM PUBLIC,anon,authenticated,service_role',item.tablename);
  END LOOP;
END;
$storage$;
-- Leave private ownership with migrator while the operator uses their own Auth
-- REFERENCES right. ADD CONSTRAINT validates existing rows (no NOT VALID gap).
-- Every role change, constraint and restoration is inside this same transaction.
RESET ROLE;
SELECT app_auth_bridge.require_install_context(false);
DO $inherit$
BEGIN
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT TRUE GRANTED BY %I', session_user, session_user);
END;
$inherit$;
SELECT app_auth_bridge.require_install_context(true);
ALTER TABLE app_private.profiles ADD CONSTRAINT profiles_id_fkey
  FOREIGN KEY (id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.bootstrap_contexts ADD CONSTRAINT bootstrap_contexts_owner_id_fkey
  FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.legal_acceptances ADD CONSTRAINT legal_acceptances_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.customers ADD CONSTRAINT customers_id_fkey
  FOREIGN KEY (id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.consent_events ADD CONSTRAINT consent_events_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.staff_invitations ADD CONSTRAINT staff_invitations_intended_user_id_fkey
  FOREIGN KEY (intended_user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.staff_sessions ADD CONSTRAINT staff_sessions_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.operation_contexts ADD CONSTRAINT operation_contexts_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
ALTER TABLE app_private.audit_events ADD CONSTRAINT audit_events_actor_id_fkey
  FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON UPDATE NO ACTION ON DELETE RESTRICT NOT DEFERRABLE;
DO $restore$
BEGIN
  IF (SELECT count(*) FROM pg_catalog.pg_constraint AS c
      JOIN pg_catalog.pg_class AS t ON t.oid = c.conrelid
      JOIN pg_catalog.pg_namespace AS n ON n.oid = t.relnamespace
      WHERE n.nspname = 'app_private' AND c.contype = 'f'
        AND c.confrelid = 'auth.users'::regclass AND c.convalidated
        AND NOT c.condeferrable AND c.confdeltype = 'r' AND c.confupdtype = 'a'
        AND t.relowner = 'stratum_migrator'::regrole::oid) <> 9 THEN
    RAISE EXCEPTION 'Identity storage requires nine validated native Auth FKs';
  END IF;
  EXECUTE pg_catalog.format('GRANT stratum_migrator TO %I WITH INHERIT FALSE GRANTED BY %I', session_user, session_user);
END;
$restore$;
SELECT app_auth_bridge.require_install_context(false);
COMMIT;
