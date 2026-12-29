# Hosted Supabase status

Verified on 2026-11-16 for project `ualwfecuokvnwpshfudl`.

The remaining 139 production SQL inputs were installed in one transaction after a successful local installation and a successful hosted rehearsal ending in `ROLLBACK`. Together with the original eight foundation inputs, the hosted database now contains all 147 production inputs. Synthetic Auth users, fixtures and test scripts were excluded from the hosted batch.

| Check                              | Verified result                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| Local source files                 | All 139 remaining files match their documented SHA256 hashes                  |
| Local SQL checks                   | Full platform/refund assertions and 48 staff transaction cases passed         |
| Hosted catalog comparison          | 12 sections match; no unresolved differences                                  |
| Private tables                     | 91, all owned by `stratum_migrator` with RLS enabled                          |
| Private/Auth bridge functions      | 352, including matching bodies, signatures and permissions                    |
| Existing business and Auth records | Preserved; initial installation created no user/owner/customer/staff fixtures |
| Internal operation allowlist       | Increased from 15 to the intended 56 definitions                              |
| Hosted final batch SHA256          | `3553827a82a6acd781d0e31be30b7163fce7e99e3adb8f7c5d533a73ad6f33af`            |

The comparison covers schemas, roles, relations and columns, functions, constraints, indexes, triggers, enums, RLS policies, default permissions and public-schema privileges. PostgreSQL 17 owner `MAINTAIN` permissions and the managed Auth projection types are recognized provider differences. The separately configured `stratum_admin_login` is a hosted runtime role, not an extra superuser.

## Where to see the installation

In Supabase **Database → Tables**, select the **`app_private`** schema. The SQL Editor's eight saved snippets are saved documents; they are not a count of installed database changes. CLI execution does not create additional saved editor snippets. The `app_auth_bridge` schema contains the four managed Auth projection views. Do not expose either private schema through the public Data API.

Do not run `supabase db push` or replay the prepared batch on this project. This repository's separately ordered permissions, migrations and bootstrap inputs were installed through the reviewed operator transaction, rather than the CLI's normal migration-history workflow. Future schema changes need new reviewed migrations; applied inputs must remain unchanged.

## What still prevents production readiness

- **Redis:** the owner supplied an existing free-plan Upstash endpoint, but its token has not been saved locally. Follow [the admin Redis guide](../stratum/redis-setup.md). Use `STAFF_RATE_LIMIT_REST_URL` and `STAFF_RATE_LIMIT_REST_TOKEN`, only on the admin site. Live scripts, expiry, isolation and availability still need verification.
- **Runtime database connections:** install the restricted connection credentials and Supabase CA certificate in each app's private environment, then verify its real hostname/TLS and fixed-operation access. Schema comparison does not test a runtime login or password. Use the variable names in each app's template; never use the migration operator or a service-role credential as a fallback.
- **Owner established on 2026-11-18:** the private operator ceremony verified the existing account and current TOTP/AAL2, then established the active permanent superuser. An independent read-only Supabase check confirms owner present, bootstrap closed, one verified application authenticator and the installed owner-only exemption in forward0068. The creation wizard was removed after success at the owner's request. The existing Auth UUID is preserved; other staff/customer policy requirements remain. Live application sign-in/native admission still require runtime verification; see [the owner and TOTP status](ENVIRONMENT_AND_OWNER_SETUP.md).
- **Domains and Google sign-in:** configure both sites' actual origins and supported callback URLs, then verify the real Google callback, session issuance, MFA and revocation. Keep review switches unset until their checks pass.
- **Application records:** publish genuine staff/customer terms, notices and other required policy/content records. No legal acceptance, identity, customer eligibility or provider activation was invented by this installation.
- **Other services:** live Paystack/Google Pay and M-Pesa Daraja require merchant credentials and provider verification; Daraja Till confirmation and phone prompts remain implementation work. Brevo is the sole email provider: Auth SMTP settings belong in Supabase, while private transactional API keys/sender verification and live delivery remain pending. The current hosted SMTP credentials/provider host were not independently inspected during this update. MQTT still requires configuration and real-device verification.
- **Recovery:** the project's backup listing reported no available backup and no PITR. Establish and verify an appropriate recovery procedure before storing real customer or payment data; no paid backup option was enabled.

The schema installation is complete. The system's live sign-in and provider readiness remain unverified until the remaining setup above is complete.
