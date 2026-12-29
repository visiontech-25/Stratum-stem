# Owner, sign-in, emails and landing media

Updated 2026-11-20. The application is not fully operational simply because its
database tables and page source exist. This is the focused setup checklist.

## Permanent owner established

On 2026-11-18, the private operator ceremony established the existing verified
account as the active permanent superuser. An
independent read-only Supabase check confirmed the owner is present, bootstrap is
closed, one application authenticator is verified and migration0068's owner-only
terms/privacy exemption is installed. Other staff/customer requirements remain.

The one-time creation wizard and its launcher were removed at the owner's request
after successful verification. Owner identity, password and authenticator remain
stored in Supabase Auth; removing local tools does not remove the account.

Use the saved Stratum password and the current code from the authenticator's
Stratum entry for normal admin sign-in. No further owner creation is required.
Same-identity recovery follows [the operator runbook](RUNBOOK.md); the separate
`tools/setup-owner-auth.ps1` helper remains for private Auth/TOTP verification.
It requires an operator-maintained, Git-ignored `tools/.env.owner.local` with
`OWNER_ID` and `OWNER_EMAIL` from the independently verified owner record.
Never commit those identifiers or put a password in that file.
The Supabase CLI remains available for database maintenance.

## Admin sign-in environment: stratum/.env.example

Put real values in the ignored `stratum/.env.local` or the private admin site's
hosting environment, keeping the template credentials blank.

| Variable                                                    | Value/source                                                                                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ORIGIN`                                                | `http://127.0.0.1:3001` locally; the admin HTTPS origin in production                                                               |
| `SUPABASE_URL`                                              | `https://ualwfecuokvnwpshfudl.supabase.co`                                                                                          |
| `SUPABASE_PUBLISHABLE_KEY`                                  | This project's publishable key                                                                                                      |
| `SUPABASE_DATABASE_URL`                                     | Supabase Connect endpoint without credentials; existing template default is the pooler endpoint                                     |
| `SUPABASE_DATABASE_CA_PEM`                                  | Supabase's verified public database CA; already present in the template                                                             |
| `STAFF_DATABASE_USER` / `STAFF_DATABASE_PASSWORD`           | Restricted `stratum_admin_login` credentials, with pooler project suffix where required; separate from the owner's account password |
| `STAFF_CSRF_SECRET`                                         | Independent cryptographically generated application secret                                                                          |
| `STAFF_TURNSTILE_SITE_KEY`                                  | Public Cloudflare widget key; known default now inserted in the admin pair, matching the secret stored in Supabase Auth             |
| `STAFF_RATE_LIMIT_REST_URL` / `STAFF_RATE_LIMIT_REST_TOKEN` | Matching admin Upstash REST endpoint and writable token                                                                             |

The `STAFF_*_REVIEWED` decisions in admin `src/lib/runtime-reviews.json` and the
chosen `ADMIN_RUNTIME_MODEL` reviews must reflect
actual checks. Creating an owner does not establish Redis/TLS/session/callback
readiness. Sign-in remains disabled until its real configuration is valid. Do not
switch all reviews on together to make the buttons work. Admin `/login` leads to
`/mfa`, then the protected workspace after native admission.

The admin password form now loads a nonce-authorized Turnstile widget and sends
its fresh token to Supabase. Expired/failed checks prevent password submission.
Both local files and examples have matching inventories (176 admin, 39 public)
with private credentials retained. The 2026-11-19 names-only check found all
sign-in fields present; both sites still have pending runtime/Auth review flags.
See [all variables and their sources](ENV_VARIABLE_REFERENCE.md).
Nonsecret review switches for both sites now live in their respective
`src/lib/runtime-reviews.json`; existing decisions and security checks were preserved.

## Public sign-in environment: stratum-stem/.env.example

| Variable                                                              | Value/source                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_ORIGIN`                                              | `http://127.0.0.1:3000` locally; the public HTTPS origin in production      |
| `NEXT_PUBLIC_SUPABASE_URL`                                            | The same Supabase HTTPS project URL                                         |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`                                | The project's publishable key                                               |
| `ACCOUNT_CSRF_SECRET`                                                 | Independent secret, different from admin                                    |
| `ACCOUNT_RATE_LIMIT_REST_URL` / `ACCOUNT_RATE_LIMIT_REST_TOKEN`       | Matching isolated public Upstash endpoint/token                             |
| `ACCOUNT_ABUSE_NAMESPACE`                                             | `stratum-public-local` locally; reviewed production namespace later         |
| `ACCOUNT_TRUSTED_NETWORK_HEADER`                                      | `x-real-ip`, only behind ingress that overwrites caller values              |
| `NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY` / `ACCOUNT_TURNSTILE_SECRET` | Matching Cloudflare Turnstile widget credentials for the site's exact hosts |

Public Auth also requires its `ACCOUNT_*_REVIEWED` checks, including
`ACCOUNT_INITIATION_PRESENTATION_REVIEWED`. The public site must not receive an
admin database password, project secret key or Brevo API key.

In Supabase Auth, enable the intended email/password provider and exact callback
URLs: `http://127.0.0.1:3001/auth/callback` and
`http://127.0.0.1:3000/auth/callback`; add their production counterparts later.
Recovery additionally uses `/auth/recovery/callback` on the public origin.

No owner-email or owner-password environment variable is required. These belong
to Supabase Auth, and the password is hashed by Supabase through its supported API.
This follows Django's interactive administrator setup idea without installing
Django or granting the app PostgreSQL's infrastructure superuser privileges.

## Brevo confirmations and billing

The existing key fields were already present and are now annotated in the admin
template. Configure these only in private admin settings:

| Workflow                                      | API key                    | Other required settings                                                                           |
| --------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------- |
| Inquiry confirmation                          | `INQUIRY_BREVO_API_KEY`    | `INQUIRY_SENDER_EMAIL`, verified sender, inquiry runtime/delivery reviews                         |
| Staff invitations                             | `INVITATION_BREVO_API_KEY` | `INVITATION_SENDER_EMAIL`, verified sender, invitation runtime/delivery reviews                   |
| Payment receipts and billing/reminder notices | `BILLING_BREVO_API_KEY`    | `BILLING_SENDER_EMAIL`, reviewed `BILLING_DELIVERY_DAILY_LIMIT`, billing runtime/provider reviews |

Get transactional API keys from Brevo **SMTP & API → API Keys**. Their field names
are different so each workflow can be configured deliberately. Auth confirmation
and recovery emails use the existing Brevo SMTP connection configured in Supabase,
which this change preserves. SMTP keys and transactional API keys differ.

Providing keys alone does not prove a payment, email delivery, provider callback
or shared Free-plan quota. Live delivery still needs a verified sender and an
actual end-to-end check. Daraja Till confirmation and payment prompts remain
unfinished; a Brevo key cannot enable them.

## Where landing photos and videos appear

The landing page's **Showcase**, after Services, now reserves four visible frames
when media is absent or publication is disabled. A failed feed is labelled
temporarily unavailable. Actual published cards replace the placeholders.

The current guide's section5.8 implements **admin-published hosted links**.
Upload your photo/video to its approved external host, then paste its URL in the
admin Images/video portal, select `home.showcase`, save, approve and publish.
Images require alt text; supported video players load only after a visitor clicks.
An admin draft does not appear publicly. Direct file uploads into Stratum are not
implemented by this link workflow and require a separate storage design.

Admin `MEDIA_IMAGE_HOSTS`, public `PUBLIC_MEDIA_IMAGE_HOSTS`, the SQL allowlist and
deployed CSP must agree. Genuine `MEDIA_*` and `PUBLIC_MEDIA_*` reviews are still
required. The hero currently remains decorative: a separate hero-media placement
and Studio/Academy grouping are additional guide gaps, not completed by these frames.

## 2026-11-20 configuration verification

The approved cleanup is complete for both applications. Environment files retain
credentials and deployment settings; nonsecret review decisions now come from
versioned server configuration, with the previous decisions preserved.

- Admin `pnpm check` passed, including 1,087 tests; public `pnpm check` passed,
  including 1,163 tests. Both production builds passed.
- The helper suite passed 32 tests. Desktop/mobile browser suites passed 36 admin,
  54 public and eight isolated CAPTCHA tests.
- The production artifact check found no test files in either application's
  deployment output. The environment migration check reported matching local and
  template inventories, no further changes and preserved credentials.
- Screenshot review confirmed visible landing media waiting frames and the
  admin's unavailable-sign-in state. Owned browser test ports were stopped.

These checks used synthetic provider responses where necessary. Live sign-in
remains disabled by pending Auth, abuse-control, session, ingress/TLS and MFA
admission reviews in each application's `src/lib/runtime-reviews.json`. Real
Supabase sign-in and MFA, Redis connectivity, restricted SQL access and Brevo
delivery still require end-to-end verification before activation. The permanent
owner is already established and does not need another creation script.

## Remaining guide gaps

The earlier build reports prove source/build checks, not complete operational
readiness. The focused gaps are live admin/public sign-in configuration,
real Brevo delivery, approved published
media/content, hero-media placement/grouping, actual payment-provider activation
and Daraja implementation. Broader documented work includes partial/multiple
refunds, complete account erasure/retention, scheduled debt preparation, native
domain/race coverage and the guide's semantic assessment. No overall completion
percentage or launch-readiness claim is established.

See [the detailed environment guide](ENVIRONMENT_AND_OWNER_SETUP.md),
[current verification limits](VERIFICATION_NEXT_STEPS.md) and
[the active build guide](guide/Stratum_Stem_Build_Guide%20.md).
