-- Fixed private-session runtime surface; authored locally, NOT RUN.
-- Apply after migrations/0001..0004. This is operator SQL, never app startup SQL.
-- Hosted Auth compatibility, original issuance, signed/live identity and exact MFA,
-- CA/hostname-verified TLS and isolated credentials/processes remain activation gates.
-- No LOGIN/password, membership, provider setup or real owner is provisioned here.
-- Synthetic evidence: run pre-grant 0005/0006 assertions BEFORE this file, then
-- separate tests/0008_staff_runtime_assertions.sql. Never weaken the baseline.
BEGIN;
SET LOCAL ROLE stratum_migrator;

-- Reset this bounded schema's runtime surface before applying the exact allowlist.
-- No blanket EXECUTE grant, direct table/sequence grant or internal helper access.
REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon, authenticated, service_role,
  stratum_admin, stratum_ingest, stratum_payment, stratum_outbox, stratum_demo;
REVOKE ALL ON ALL TABLES IN SCHEMA app_private FROM PUBLIC, anon, authenticated,
  service_role, stratum_admin, stratum_ingest, stratum_payment, stratum_outbox, stratum_demo,
  stratum_bootstrap;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM PUBLIC, anon, authenticated,
  service_role, stratum_admin, stratum_ingest, stratum_payment, stratum_outbox, stratum_demo,
  stratum_bootstrap;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC, anon, authenticated,
  service_role, stratum_admin, stratum_ingest, stratum_payment, stratum_outbox, stratum_demo;

-- Preserve the separately gated operator-only bootstrap installer for its owner
-- ceremony. It is never available to stratum_admin or a capability/public role.
-- Internal identity/session validators, context access/consume/finish functions,
-- policy helpers, triggers and revocation writers remain ungranted to runtime.
GRANT USAGE ON SCHEMA app_private TO stratum_admin;
GRANT EXECUTE ON FUNCTION
  app_private.admit_staff_session(text,uuid,uuid),
  app_private.record_staff_step_up(text,uuid,uuid,text,text,text,uuid,uuid),
  app_private.begin_staff_operation(text,uuid,uuid,text,text,text,uuid),
  app_private.staff_list_sessions(),
  app_private.staff_logout(),
  app_private.staff_revoke_session(uuid),
  app_private.staff_revoke_all_sessions()
  TO stratum_admin;

-- BFF values must originate from supported verified server Auth, not browser
-- metadata/JWT GUCs. Admission and MFA recording each use their own short DB
-- transaction. A bound operation uses begin -> ONE fixed handler -> COMMIT;
-- the handler consumes/finishes internally. Never finish a second time, and
-- never hold a transaction or authority lock across provider/network calls.
COMMIT;
