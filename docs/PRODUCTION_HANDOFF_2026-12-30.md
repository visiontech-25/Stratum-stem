# Production handoff — 2026-12-30

**Paused at the user's request.** Both sites are stopped. No listeners on customer port 3000 or admin port 3001, and no matching project server or test processes. The PostgreSQL harness removed its disposable resources. No commit, push, deployment, hosted database change, account change or payment was made in this pass.

Branch `updates/account-runtime-2026-12-29`, HEAD `4579c97`. The work is local and uncommitted (85 tracked files modified and 16 untracked before this note). Preserve the imported design and local changes. Do not reset or replace the working tree. Keep private configuration out of Git and logs.

## Last verified state

- `pnpm check` passed for both apps: admin 1,101 tests, customer 1,169, plus contracts, source boundaries, lint, types and formatting. After that, 13 more session tests were added. The expanded focused runs passed (9 admin, 8 customer) and both TypeScript checks passed. The full suites were not rerun after the test-only additions.
- Both `pnpm build` and `pnpm check:artifacts` passed. Build manifests included all 35 admin and 30 customer page routes. This confirms compilation, not access or a working business transaction on live domains. Run heavy checks one site at a time because of previous Windows memory pressure.
- Latest edits retained input received during an in-flight session check on both sites. The 15-minute app boundary was tested with synthetic cookies. Provider logout and native session expiry at that exact deadline remain unverified. Earlier browser checks covered Back navigation at phone and desktop widths; no live owner or customer sign-in was completed.
- Disposable PostgreSQL 16: 160 SQL inputs applied, including migrations 0068 and 0069 and `supabase/tests/0015_billing_policy_signers.sql`; all 48 staff transaction cases passed and the cluster was removed. The final run covered owner draft, independent cofounder approval, owner publication, prohibited actions, a different subsequent draft, and withdrawal history showing the actually published Till. Synthetic only; no merchant or hosted changes.

## Resume here

1. **Use the Supabase CLI for Supabase work**, as requested. It was not on PATH in this shell. Check for a project-local CLI or approved installation, verify the intended project and compare migration history read-only first. The repository has interleaved permission scripts and migrations; do not blindly push or replay the installation. Get approval before any hosted changes. `0069_billing_policy_signers.sql` and the new billing reader contract must be released together. Confirm the proposed independent signer rule before enabling it.
2. Rerun `pnpm --dir stratum check`, then `pnpm --dir stratum-stem check` for final totals. Next code task under review: expand `stratum/src/lib/workspace-readiness.ts` and its test to identify missing invitation encryption and billing period settings, and distinguish public inquiry intake, customer accounts, payment and receipt backends from admin editors. No edits for that expansion were started.
3. **Not ready to launch.** The checked-in production decisions remain off (0/276 admin, 0/99 customer); evaluate the required reviews individually. Local origins are HTTP. Only staff and staff legal database pairs were present locally; presence is not proof of native grants. Verify HTTPS domains, restricted per-capability logins, TLS and permissions. Never copy admin credentials into the customer site or turn on reviews to hide disabled tools.
4. Verify authenticated staff and customer journeys end to end, including settings, MFA, logout, publishing, inquiry delivery, approved terms and prices, onboarding, M-Pesa merchant verification, reconciliation and receipts. Earlier public reads returned empty content, including contact channels. Do not invent records. Pending features include staff password changes and owner-approved recovery, additional authenticators with the original owner factor protected, payment-change notifications, MQTT activation and integrated shared Calendar. Keep Paystack deferred.

Leave both servers off until requested. No outstanding background jobs from this work.
