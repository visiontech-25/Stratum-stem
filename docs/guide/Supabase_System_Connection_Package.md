# Supabase system-connection package

Updated: 2026-11-07. **Local source authored, NOT RUN. Database setup has not been performed.** This is an operator/reference bundle, not a deployed database, complete application export, independently reviewed SQL apply sequence or executable installer.

## Read first

1. Read `supabase/guide.md` for account preparation, key classification, conditional install authority, exact prerequisites and the four independent disposable branches.
2. Read `stratum/guide.md` for private identity/MFA/session boundaries and `stratum/redis-setup.md` for the separate Upstash service. Redis has not been provisioned and requires no Supabase SQL.
3. Application manifests/lockfiles, blank example configuration and selected current integration/regression source are reference materials. This package does **not** contain complete runnable applications. Do not install or build either app from this partial bundle; use its complete independent application checkout for the final campaign.
4. Treat a received/downloaded ZIP as untrusted data. Inspect names first, extract into its own new empty directory, and never run scripts or an interpreter from that extraction directory. Review code before copying it into a separate approved tooling/application directory. Any Python used to inspect a received archive must run with `-I`. Do not extract over an application, existing SQL history or a real environment file.
5. `PACKAGE_MANIFEST.json` records packaged relative paths, byte lengths and SHA256 values. It detects accidental mismatch only; hashes inside the same ZIP are not a signature or independent provenance. Verify against a trusted source before execution.

## What changed from the previous package

- `permissions/0003_auth_bridge.sql`: operator-owned narrow Auth read views and fixed install-context validation, without direct migrator/runtime Auth authority.
- Current storage/staff migrations: nine plus three validated native `auth.users(id)` foreign keys, exact transactional inheritance/restoration and retained migrator ownership.
- `tests/0008_staff_runtime_assertions.sql`: separate post-grant seven-entrypoint and negative-access definitions.
- `tests/0009_auth_bridge_assertions.sql`: synthetic bridge, membership, ownership, native FK/trigger and denial definitions.
- `tests/0010_native_transactions.sql`: eighteen-section native transaction/install input, cases only.
- `stratum/scripts/sql-{harness,owner-campaign,staff-campaign,native-campaign}.mjs` and adjacent regression files: caller-supplied ordered paths, fixed campaign selection, native dispatch, fixed-label/SQLSTATE diagnostics and owned-resource cleanup source.
- Current private/public integration and adjacent source definitions, updated application/SQL guides and this runbook. Useful previous package reference categories are retained; no real environment or privileged credential is included.

## Hosted operator order — conditional, not approved for execution here

| Order | File | Boundary |
| --- | --- | --- |
| 1 | `supabase/permissions/0001_roles.sql` | Fresh role/schema foundation; no LOGIN/password. |
| 2 | `supabase/permissions/0003_auth_bridge.sql` | Operator-owned read bridge and required effective-rights/membership/Auth-shape checks. |
| 3 | `supabase/migrations/0001_identity_storage.sql` | Migrator-owned tables; nine validated native Auth FKs. |
| 4 | `supabase/migrations/0002_owner_guards.sql` | Permanent-owner guards. |
| Separate installer | `supabase/bootstrap/0001_establish_owner.sql` | Requires all four above; installs a function, never invokes a real ceremony. |
| Staff continuation | `supabase/migrations/0003_staff_authorization.sql`, then `0004_staff_session_operations.sql` | Three more native Auth FKs and fixed session authority/operations. |
| Separately reviewed runtime grants | `supabase/permissions/0002_staff_operations.sql` | After migrations 0001–0004; exact seven runtime entrypoints, no LOGIN or direct data/helper access. |

The bootstrap installer is distinct from a real owner invocation, and staff continuation does not authorize that invocation. Synthetic `tests/` files are **never** sent to hosted SQL Editor; fictitious owners, identities and legal acceptance cannot satisfy a real ceremony. Seven initial cofounders does not authorize invented people or grants.

Before any separately authorized hosted apply, confirm PostgreSQL 16+, the actual expected managed Auth shape/owners, operator effective schema USAGE and users REFERENCES, four required SELECT projections, private-object/membership authority and provider support for referenced-side native FK machinery. Effective REFERENCES is not grant-option authority. The active operator self-edge and optional exact inert creator edge (superuser OID 10) are authored assumptions, not established hosted behavior. Unsupported rights/shape/provider policy must stop setup; no assumed managed role, broad ownership transfer or weaker trigger fallback.

These CREATE scripts are fresh-install source, not an idempotent repair/reset tool. For partially applied state, inspect committed migration history, roles, exact grantors/membership options, schema/object owners, ACLs and constraints. A preceding committed foundation can survive a later rollback. Stop on the first error; retain nonsecret filename/hash/status evidence and use only a reviewed state-specific forward fix or separately authorized disposable reset. Do not blindly rerun roles, revoke creator grants, delete Auth rows or modify applied history to hide drift.

## Disposable verification inputs — defer until full campaign

Every invocation starts a fresh owned loopback cluster. Each case clones its own database. Owner and native need open bootstrap; staff starts independently and closes it only through the fictitious seed. Follow the complete explicit ordered input lists in `supabase/guide.md`:

| Independent branch | Explicit selection | Distinct cases file | Ordered-input distinction |
| --- | --- | --- | --- |
| Owner | `owner` | `tests/0003_owner_transactions.sql` | Roles → bridge → storage/guards → installer → owner seed/assertions → 0009. |
| Native | `native` | `tests/0010_native_transactions.sql` | Same owner/open-bootstrap baseline; no staff migration/seed. |
| Pre-grant staff | `staff` | `tests/0007_staff_transactions.sql` | Roles → bridge → migrations 0001–0004 → installer → owner/staff seeds → 0005/0006 → 0009; no runtime grants. |
| Post-grant restricted assertions | `staff` | `tests/0007_staff_transactions.sql` | Independent pre-grant baseline, then runtime grants, then 0008. |

Files 0003/0007/0010 are **`--cases` only, never ordered `--sql`**. 0008/0009 are synthetic ordered assertion inputs, not transaction cases or hosted setup. The post-grant operator campaign is not restricted LOGIN/process/TLS evidence; nested 0008 assertions do not prove separate-client restricted runtime concurrency.

Example **native** invocation for the later approved full campaign, from a complete reviewed private application/tooling directory (not the downloaded extraction). Substitute actual reviewed absolute paths; this example has not been executed:

```powershell
node "C:\reviewed\stratum\scripts\sql-harness.mjs" --campaign native --pg-bin "C:\reviewed\postgresql\bin" --sql "C:\reviewed\supabase\tests\0000_auth_fixture.sql" --sql "C:\reviewed\supabase\permissions\0001_roles.sql" --sql "C:\reviewed\supabase\permissions\0003_auth_bridge.sql" --sql "C:\reviewed\supabase\migrations\0001_identity_storage.sql" --sql "C:\reviewed\supabase\migrations\0002_owner_guards.sql" --sql "C:\reviewed\supabase\bootstrap\0001_establish_owner.sql" --sql "C:\reviewed\supabase\tests\0001_owner_seed.sql" --sql "C:\reviewed\supabase\tests\0002_owner_assertions.sql" --sql "C:\reviewed\supabase\tests\0009_auth_bridge_assertions.sql" --cases "C:\reviewed\supabase\tests\0010_native_transactions.sql"
```

The runner imports `pg` from its private-app environment; regression source uses that app's Vitest. Current reference manifest records Node `>=24.11.1 <25`, pnpm `12.16.1` and pg `8.23.1`. Do not create a root workspace, shared runtime or `supabase/` package to satisfy imports. No PostgreSQL installation/start or dependency installation is authorized by receiving this package.

Only absolute, distinct regular SQL inputs are accepted (one to192 ordered `--sql` files, each at most1MiB, one `--cases`, optional absolute `--pg-bin`). The input limit was extended and regression-tested for the owner-approved full source installation campaign on2026-11-14. No hosted strings or ambient `PG*`/`NODE_PG_FORCE_NATIVE` settings are accepted, even empty values. Selection never follows a filename. The fixed report is written under the reviewed private application's `test-results/sql-harness.json`; it contains nonsecret basenames/hashes and fixed diagnostics, not SQL/private payloads. Preserve separate branch reports in approved evidence storage so later invocations do not overwrite earlier branch evidence.

## Connections and activation remain separate

- Use the exact project's official dashboard/documentation to obtain the project URL/key classification and supported database endpoint/pooler details. Do not guess endpoints, passwords or pooler compatibility.
- Configure each complete application independently using its ignored `.env.local` and separately authorized hosting environment. Example files are documentation, not working credentials or permission to enable review switches.
- Public app: public-safe publishable/anon identifier only where implemented; no unrestricted database or secret/service-role credential, including on its server.
- Private app: reviewed server-only restricted database connection with CA/hostname verification, isolated credentials/processes and exact role context; no owner/service-role fallback or disabled TLS. Role SQL creates no restricted LOGIN.
- Google/email/MFA dashboard configuration, delivery, actual signed/live identity, original issuance, challenge provenance and revocation must be independently verified. SQL cannot configure all providers or hosting.
- Upstash review must establish command/key scope, isolation, actual shared atomicity/expiry/retention/failover, rotation/drain and costs. Do not replace the consume-once store with per-process state.
- No shared-domain Auth cookies, customer-to-staff authority, fabricated owner UUID/legal acceptance or automatic activation.

## Evidence and failure handling

Package checks can establish entry inventory, byte equality, SHA256 consistency and ZIP CRC readability only. They cannot establish SQL syntax/privileges, native concurrent integrity, actual transaction commit/rollback, managed grants, physical client closure/DROP, application compilation, browser behavior or readiness.

Native source defines eight overlaps and four installs; required blocking combines matching transaction-ID locks, `Lock/transactionid` activity and `pg_blocking_pids`. Memberships are cluster-global: database DROP alone is not membership cleanup. Explicit rollback, independent exact-edge comparison and guard checks must not be skipped or replaced by a repair grant. A never-settling cleanup query is not bounded by the native runner itself; failure/cancellation/physical shutdown remains a verification obligation.

Historical disposable execution remains **exit 2 / NOT RUN: Harness/precondition/campaign failure**, cause undetermined. Current SQL/operator/application regression source is **NOT RUN**, not passing. Keep authored, independently reviewed, tested, hosted-applied and manual/external evidence distinct. During authoring, run no tests/lint/types/format/builds/apps/SQL. The full campaign follows local implementation; live services, real owner, deployment, costs, publication and Git changes need separate authorization.
