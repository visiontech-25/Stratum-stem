# Environment, Brevo, sign-in and permanent-owner setup

Updated: 2026-11-19. This guide describes the current implementation and the
remaining setup. The database installation and permanent-owner establishment are
complete; live application sign-in and provider delivery remain unverified.

The owner explicitly chose exemption from staff terms/privacy on2026-11-18.
The permanent superuser, saved account password and application authenticator are
established. Bootstrap is closed and the one-time creation wizard was removed
after verification. Installed forward0068 applies this exception only to that owner; it does not waive identity,
MFA or other staff/customer requirements. See the shorter
[owner, sign-in, email and media checklist](OWNER_SIGNIN_MEDIA_CHECKLIST.md).

## What has been filled

The two `.env.local` files follow their matching templates and preserve
existing credentials. Known public Turnstile widget defaults are filled in both
pairs; secret fields stay blank in examples. The billing, inquiry and invitation Brevo API-key
fields are restored in both admin environment files for application notices.
Supabase's existing SMTP connection handles sign-in and account-creation emails.

The examples declare 176 admin fields and 39 public fields. Each local file
retains its example's fields and section order without duplicate assignments;
the public template labels the retained unused legacy Redis token. Saved
local values, including multiline credentials, were preserved
and compared before and after rearranging. Additional local notes are retained
at the end. Two unused, empty admin
webhook-signing aliases were removed; Brevo uses the dedicated webhook-token
fields. Local credentials remain private and populated where available, while
example credentials deliberately stay blank. The files should match in names
and approved defaults, not in secret values.

Known local addresses:

| Purpose              | Address                                    |
| -------------------- | ------------------------------------------ |
| Admin                | `http://127.0.0.1:3001`                    |
| Public               | `http://127.0.0.1:3000`                    |
| Supabase             | `https://ualwfecuokvnwpshfudl.supabase.co` |
| Supplied admin Redis | `https://giving-tuna-125722.upstash.io`    |

Brevo is the sole application email provider. Authentication emails use the
Brevo SMTP connection in Supabase. Application inquiry, invitation and billing
senders call `https://api.brevo.com/v3/smtp/email`. There is no alternative email
provider fallback. A supported Supabase SDK operation named `auth.resend` means
requesting another confirmation email through Supabase's configured SMTP service;
it does not select a different mail provider. The visible button now says
**Send confirmation email again**. Historical design documents are superseded by
this guide for current email configuration.

## Start with the actual sign-in blockers

The owner confirmed the admin/public Upstash values and Supabase Turnstile setup
are entered. Inventory synchronization inserted the known public widget key where
missing/blank, with existing credentials and reviews preserved. A names-only check
on 2026-11-19 found no missing sign-in field names, but both runtimes remain
disabled because their Auth/security review flags are still false. This disabled
state does not validate credential formats or prove provider/database access.

Admin now obtains a fresh browser CAPTCHA token and forwards it to Supabase during
password sign-in. Its public key is `STAFF_TURNSTILE_SITE_KEY`; Supabase keeps the
matching secret. Public uses `NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY` with
`ACCOUNT_TURNSTILE_SECRET` for its own checks. See the [complete variable
reference](ENV_VARIABLE_REFERENCE.md) for every name, source, format and review.

The Supabase foundation values, staff database connection/certificate, both CSRF
secrets and the public account Turnstile entries are present locally. Presence
does not prove that a credential works. Do not replace them unnecessarily or
copy the admin Redis credential into the public site. Provider free-plan limits
and isolation must be checked before creating another resource or paying.
The public URL/token must identify the same intended public Upstash store before
the credential can be verified.

Upstash's [official Redis pricing](https://upstash.com/pricing/redis), checked on
2026-11-16, permits one free database per account. A second database in the same
account needs a paid plan. Keep the supplied database for admin. The owner has
chosen to create the public database separately: use the account intended for
public, select **Free** where offered, and verify the displayed cost before
creation. Open that database's **REST API** section and save its URL as
`ACCOUNT_RATE_LIMIT_REST_URL` and its writable token as
`ACCOUNT_RATE_LIMIT_REST_TOKEN` in `stratum-stem/.env.local`. Replace the
already-entered public token if it belongs to the admin database; public needs
its own matching credential. The admin writable token goes in
`STAFF_RATE_LIMIT_REST_TOKEN` in `stratum/.env.local`. Later, put each pair only
on its corresponding Netlify site. No paid resource was created by this update.

Reviews now live in each application's `src/lib/runtime-reviews.json`, outside
both environment files. The migration moved 256 admin and 87 public environment
switches while preserving every existing decision. The JSON also includes disabled
prerequisites already used by specialized consumers. Old review environment values
are ignored in development/production; remove them from Netlify on deployment.
See the [review decision reference](RUNTIME_REVIEW_REFERENCE.md).

Reviews also remain pending. JSON `false` keeps the corresponding
operation disabled. SQL installation alone does not establish callback security,
live session issuance, Redis durability, trusted ingress, MFA or revocation.
Changing every review to `true` would bypass these prerequisites.

## Brevo SMTP for Supabase Auth: step by step

Supabase uses Brevo SMTP for sign-in and account-creation emails. Preserve its
existing SMTP settings. Inquiry confirmations, invitations and billing/payment
reconciliation notices use the restored transactional API-key fields in the private
admin environment. Keep delivery review switches false until the sender, provider
contract, quota and runtime checks actually pass. SMTP keys cannot replace API keys.

1. Sign in to [Brevo](https://app.brevo.com/), using the account intended for
   Stratum. Open **SMTP & API** and its **SMTP** section.
2. Record the SMTP login shown by Brevo and generate or select its SMTP key.
   The SMTP key is the SMTP password; it is different from a transactional API
   key and from your Brevo account password.
3. Open **Senders, Domains & Dedicated IPs** in Brevo. Verify the sender email
   and, when using your own domain, its required DNS authentication records.
   An owner email address does not automatically establish verified sender status.
4. Open the Supabase project, then **Authentication → Email/SMTP settings** and
   its **Custom SMTP** panel. If it already uses Brevo, preserve its working
   settings. Enter the verified sender address and sender name, the Brevo SMTP
   login, SMTP key, host `smtp-relay.brevo.com` and port `587` with STARTTLS.
   Follow the TLS/port instructions shown by Brevo if its panel differs.
5. Save the Supabase settings. Review delivery/rate limits shared by Auth and
   application notices. SMTP delivery still needs an authorized real verification;
   configuring it does not prove inbox placement.

These SMTP credentials belong in Supabase's SMTP settings. The applications
do not read invented `SMTP_PASSWORD`, `SMTP_HOST` or provider-selection variables.
Do not put SMTP passwords in `.env.example`, GitHub or the public Netlify site.

See [Supabase custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp).

## Where every other remaining environment group comes from

| Field or group                                                                                                | Source and action                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, capability `*_SUPABASE_PUBLISHABLE_KEY`   | Supabase **Project Settings → API Keys**. Use the publishable key, never a secret/service-role key. Foundation entries are already present; capability fields are configured only for the selected private workflow.                                                                                                                                                                                                                                            |
| `SUPABASE_DATABASE_URL`                                                                                       | Supabase **Connect** supplies one PostgreSQL endpoint/database/port for all admin SQL workflows. Store `postgresql://host:port/database` once, without credentials, query options or fragments. This differs from the Supabase HTTPS API URL. Verify direct/pooler transaction and role behavior.                                                                                                                                                               |
| Capability `*_DATABASE_USER` and `*_DATABASE_PASSWORD`                                                        | A reviewed operator supplies each restricted LOGIN user and its raw password. The staff role is `stratum_admin_login`; pooler login names include the project suffix when required. The runtime adds these credentials to the shared endpoint. Never reuse the default `postgres`, migration operator, another capability's password or an Auth user password.                                                                                                  |
| `SUPABASE_DATABASE_CA_PEM`                                                                                    | Supabase database **SSL configuration** supplies the trusted CA certificate. Verify its source and save its PEM once with supported multiline quoting in the private local environment. Every SQL workflow uses this CA; hostname and certificate verification stay enabled.                                                                                                                                                                                    |
| `INQUIRY_SENDER_EMAIL`, `INVITATION_SENDER_EMAIL`, `BILLING_SENDER_EMAIL`                                     | Brevo **Senders, Domains & Dedicated IPs → Senders**. Use a verified sender matching the workflow's organization-contact setting. These remain blank until the actual verified address is confirmed.                                                                                                                                                                                                                                                            |
| `INQUIRY_BREVO_API_KEY`, `INVITATION_BREVO_API_KEY`, `BILLING_BREVO_API_KEY`                                  | Brevo **SMTP & API → API Keys**. Generate transactional API keys for inquiry confirmations, staff invitations, and billing/payment reconciliation notices. Enter them privately in the admin local or Netlify settings. These are different from the SMTP password stored in Supabase; providing keys alone does not enable delivery or complete its required reviews.                                                                                          |
| `BILLING_DELIVERY_DAILY_LIMIT`                                                                                | A reviewed allocation within Brevo's actual shared allowance. It is not an API credential. Auth/inquiry/invitation/billing consumption must fit the real account limit; no arbitrary quota is assumed.                                                                                                                                                                                                                                                          |
| `NEXT_PUBLIC_ACCOUNT_TURNSTILE_SITE_KEY`, `ACCOUNT_TURNSTILE_SECRET`; inquiry equivalents                     | Cloudflare dashboard **Turnstile → widget settings**. Obtain a matching site key/secret and allow the exact local/production hostnames. Account entries are already present. Enable and configure the hosted Supabase Auth CAPTCHA integration as required. App verification and hosted Auth verification require distinct single-use tokens.                                                                                                                   |
| Other admin `*_RATE_LIMIT_REST_URL` / `*_REDIS_URL` and token fields                                          | The admin endpoint is filled where known. Obtain matching writable tokens from Upstash and review actual capability/store isolation; repeating a URL or choosing a namespace does not prove isolation.                                                                                                                                                                                                                                                          |
| Public `INQUIRY_RATE_LIMIT_REST_URL/TOKEN`, `PUBLIC_REVALIDATE_RATE_LIMIT_REST_URL/TOKEN`                     | The appropriate isolated public Redis stores from Upstash. A public store URL cannot be inferred from the supplied admin store URL.                                                                                                                                                                                                                                                                                                                             |
| `ACCOUNT_TRUSTED_NETWORK_HEADER`, `INQUIRY_TRUSTED_NETWORK_HEADER`                                            | `x-real-ip` is the current permitted default. A trusted proxy must strip caller copies, write one valid client IP and prevent bypass. Ordinary `next dev` alone does not establish that boundary; the network-ingress reviews remain false.                                                                                                                                                                                                                     |
| `*_BACKEND_ORIGIN`, capability `*_APP_ORIGIN`, `BILLING_PUBLIC_ORIGIN`, `CACHE_PUBLIC_ORIGIN`                 | Actual admin/public deployment URLs from the two Netlify site dashboards or approved domains. Some account backend parsers require HTTPS, so the ordinary local HTTP admin URL cannot be filled as a working value there. Local inquiry explicitly supports the filled HTTP admin origin.                                                                                                                                                                       |
| `PUBLIC_CONTACT_PHONE`, `PUBLIC_CONTACT_LOCATION`, `PUBLIC_WHATSAPP_URL`                                      | The owner's approved organization phone/address and WhatsApp destination. No number/address is inferred from the email. The widget remains explicitly disabled until configured and separately reviewed.                                                                                                                                                                                                                                                        |
| `MEDIA_IMAGE_HOSTS`, `PROFILE_IMAGE_HOSTS`, `PROFILE_LINK_HOSTS` and public media/team equivalents            | Exact approved public storage/image/professional-link hostnames, matching the SQL/admin/public publication allowlists. Do not invent domains or use signed/private URLs.                                                                                                                                                                                                                                                                                        |
| `PAYSTACK_API_SECRET`                                                                                         | Paystack dashboard **Settings → API Keys & Webhooks** for the approved merchant account. The setup default is `PAYSTACK_DOMAIN=test`; a test key must match that domain. Kenya/card/Google Pay availability and real transaction fees require actual merchant verification.                                                                                                                                                                                     |
| `PAYSTACK_WEBHOOK_SIGNATURE_MODE`, `PAYSTACK_WEBHOOK_SIGNING_SECRETS_JSON`, `PAYSTACK_CHECKOUT_CHANNELS_JSON` | The actual enabled Paystack webhook contract and approved merchant methods. `modern` and `legacy` are explicit supported signature modes; do not guess one, invent signing keys or enable methods merely because their names exist.                                                                                                                                                                                                                             |
| Application `*_CSRF_SECRET`, HMAC/budget/fence/ingress/envelope/dispatch/webhook secrets                      | Cryptographically generated local application secrets, not credentials issued by Supabase/Brevo. The two common CSRF secrets are already generated independently. Generate the remaining secrets when their selected workflow, format, key sharing and runtime boundary are reviewed; never copy provider passwords into these fields or commit them. Dedicated webhook bearer tokens must also be configured in the corresponding Brevo webhook custom header. |
| `PAYMENT_CUSTOMER_POLICY_JSON`                                                                                | This legacy field deliberately stays blank; reviewed native policy publication is authoritative.                                                                                                                                                                                                                                                                                                                                                                |
| All `*_REVIEWED`                                                                                              | Real technical/operator evidence for that named prerequisite. They cannot be obtained as API keys, inferred from installation or automatically declared complete.                                                                                                                                                                                                                                                                                               |

The MQTT project controls use the approved broker/topic/device configuration;
do not invent generic MQTT environment names. Daraja Till confirmation and phone
payment prompts still need implementation and real Safaricom merchant/API setup;
there is no working Daraja environment integration to enable merely by filling a key.

Save secrets only in the matching ignored `.env.local`, using the exact declared
names. Restart the local server after edits. Later, copy the necessary values to
the corresponding Netlify site's environment settings and replace local origins
and namespaces with reviewed production values. Never upload `.env.local` itself.

## One shared Supabase database

One Supabase project serves both sites. The admin environment has the shared SQL
endpoint and CA plus each selected workflow's restricted LOGIN credentials. The
public site uses `NEXT_PUBLIC_SUPABASE_URL` and its publishable key for HTTPS Auth
and approved public reads; private customer, payment and inquiry actions call the
admin API. Database passwords and the SQL connection belong only to admin.

`stratum/.env.example` and `stratum/.env.local` now each contain one populated
`SUPABASE_DATABASE_URL` and one populated `SUPABASE_DATABASE_CA_PEM`. The example
contains the credential-free endpoint and public CA, while passwords stay only
in the ignored local file or Netlify's private environment settings. The CA is
quoted with escaped newlines in the example; the parsed certificate is unchanged.
No database endpoint, certificate or LOGIN password is hardcoded in application code.

One database still has separate restricted LOGIN accounts. A billing account,
staff account and Paystack account have different grants; sharing their endpoint
and CA does not make their usernames or passwords interchangeable. The existing
staff and staff-legal username/password pairs remain populated locally. Other
workflow passwords cannot be inferred from those accounts or from the SQL role names.

The same setting names apply on Netlify. Copy the shared endpoint and public CA
once into the admin site's environment settings, then enter only the LOGIN
credentials needed for the selected workflows. Use the actual HTTPS site origins
instead of the examples' local `127.0.0.1` origins and redeploy after saving changes.
See [the current blank-setting checklist](REMAINING_ENV_VALUES.md) for exact names
and what each needs.

After updating the examples, migrate existing local settings from the repository root:

```powershell
node tools/migrate-shared-supabase-env.mjs --check
node tools/migrate-shared-supabase-env.mjs --apply
```

The script reuses the existing endpoint/CA, extracts each legacy restricted LOGIN
without printing values, preserves other settings and reviews, and aligns both
local files with their examples. Conflicting endpoints, certificates or credentials
stop the migration before either file is written. Missing workflow passwords stay blank.
Local-only settings are retained in a separate section, including the existing
public Redis setting; the migration does not discard them.

## Enable sign-in in the correct order

1. Verify the matching Redis URL/token pairs and the
   existing Supabase, restricted database/TLS and Turnstile settings.
2. In Supabase **Authentication → Sign In / Providers**, verify email/password
   and Google configuration. Preserve the existing Google provider credentials.
   Review signup/confirmation settings and permitted identities.
3. In Supabase **Authentication → URL Configuration**, allow the exact local
   callback addresses used by each flow:
   `http://127.0.0.1:3001/auth/callback`,
   `http://127.0.0.1:3000/auth/callback`, and the public recovery callback
   `http://127.0.0.1:3000/auth/recovery/callback` when enabling recovery.
   Use exact production counterparts later. A recovery callback alone does not
   enable the separately reviewed password-recovery workflow.
4. Google Cloud's authorized redirect for this Supabase project is
   `https://ualwfecuokvnwpshfudl.supabase.co/auth/v1/callback`.
   It is different from the applications' callbacks above.
5. Establish and test the trusted public ingress, distinct CAPTCHA token handling,
   live signed/session identity, same-session MFA, CSRF, Redis quotas/expiry,
   callback completion and revocation. Complete each review only with its actual
   evidence. Public login also requires `ACCOUNT_INITIATION_PRESENTATION_REVIEWED`
   and the application's nonce-bound Proxy/document policy.
6. Start each local app from its own folder with `pnpm dev`. Use the exact
   addresses in the first table, rather than substituting `localhost`.
7. Run the name-only readiness commands from the repository root:

   ```powershell
   node docs/tools/check-auth-readiness.mjs admin --local
   node docs/tools/check-auth-readiness.mjs public --local
   ```

   An enabled parser is a configuration check, not proof that a real sign-in,
   CAPTCHA, invitation, owner bootstrap or payment works. Verify the real flows
   before claiming readiness. No real email send or provider login was performed
   as part of the code/documentation update.

## What each button and page should do

| Action after activation            | Expected flow                                                                                                                                                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public email signup at `/register` | Validate name/email and matching passwords of at least 12 characters, verify the required CAPTCHA tokens, request Supabase signup, then remain on the form with the email-confirmation notice. It does not create staff membership or automatically open a customer account.     |
| Public confirmation email          | The supported callback stages the result and opens `/auth/continue`. Use its explicit continuation action in the original browser; after verified identity, use **Continue to your customer account** to reach `/account`. Returning from email alone is not successful sign-in. |
| Public email login at `/login`     | Verify credentials/CAPTCHA and identity, then show **Continue to your customer account**, which opens `/account`. Actual customer onboarding/terms/profile operations require their separate enabled backend workflow.                                                           |
| Public **Continue with Google**    | Prepare the security challenge/request, then show **Continue to Google sign-in**. Follow that validated link to Google, choose the account, return through the callback to `/auth/continue`, explicitly finish verification, then continue to `/account`.                        |
| Admin email login                  | Successful identity authentication goes to `/mfa`; native membership, current staff policy acknowledgement and TOTP admission are checked before protected access.                                                                                                               |
| Admin **Continue with Google**     | Prepare the request and open Google's chooser through the validated Supabase authorization URL. The callback/explicit completion continues to `/mfa`; identity alone does not confer admin access.                                                                               |
| Admin MFA admission                | A verified, permitted staff session reaches the protected admin `/` workspace. A public signup cannot grant this authority.                                                                                                                                                      |

While configuration is incomplete, clicking a sign-in action clears drafts and
explains setup without sending credentials or opening Google. Password eye buttons
only reveal/mask the selected field. They do not submit, store the password or
enable authentication, and visibility resets when the form is cleared/submitted
or the existing lifecycle clears the page.

There is no public **create administrator** registration. Regular staff identities
receive reviewed intended-identity invitations and the appropriate membership.
The permanent owner is already established; see the verified status below.

## TOTP and permanent-owner status

The operator ceremony on 2026-11-18 verified the existing identity and its current
same-session TOTP/AAL2 evidence and established the active permanent superuser.
A subsequent independent read-only Supabase check confirmed the owner is present,
bootstrap is closed, one application TOTP factor is verified and the owner-only
policy exemption is installed. The original Auth UUID is preserved.

TOTP is the short-lived code generated by an authenticator app from your personal
enrollment secret, usually six digits changing about every 30 seconds. Supabase
CLI login and an email confirmation do not enroll a TOTP factor. MFA protecting
your Supabase dashboard account is separate from a project's application Auth
identity, even if both use the same email or authenticator app.

### Your authenticator steps

1. Use your existing TOTP-capable authenticator app.
2. Run `& '.\tools\setup-owner-auth.ps1'` from a private PowerShell window in
   the repository root. Enter the project's publishable key and the intended
   application's email/password there. Passwords and codes are hidden and are
   never saved. This uses the installed SDK and does not require a CLI update.
   The wizard reuses a verified application factor when present. If none exists,
   it asks you to type `ENROLL` before creating one and displays a manual setup
   key locally. Use **Add account → Enter a setup key**, select **time-based**,
   and name the entry **Stratum**. A dashboard MFA code cannot verify this factor.
3. Enter the currently displayed code for the **Stratum** entry in the private
   window. Use the factor already selected or created by the wizard.
   Successful challenge/verification marks the factor verified and establishes
   AAL2 on that same live session. A code can expire; use the next current code
   when appropriate, without inventing success or bypassing verification.
4. Keep the enrollment secret/QR and any recovery material private. On later admin
   sign-ins, open the authenticator and enter the current code at the MFA step.

The one-time owner creation wizard was removed after confirmed success, at the
owner's request. The `setup-owner-auth.ps1` helper remains for private Auth/TOTP
verification and never grants owner membership or changes a password. Normal
admin sign-in uses the saved password and the Stratum authenticator entry.

For Supabase Auth protected by Cloudflare Turnstile, this private helper opens a
temporary local browser check after the provider requests CAPTCHA. Enter the
matching widget's **public site key**, and allow `127.0.0.1` in its hostname list.
The browser receives no account credentials; its fresh token is submitted once
using the installed SDK's `options.captchaToken`. Keep the widget secret in
Supabase's CAPTCHA settings. See the [focused setup checklist](OWNER_SIGNIN_MEDIA_CHECKLIST.md).

See [Supabase's official TOTP enrollment guide](https://supabase.com/docs/guides/auth/auth-mfa/totp).
Its supported SDK flow is `auth.mfa.enroll({ factorType: 'totp' })`, display the
returned `totp.qr_code` locally, then `auth.mfa.challenge` and `auth.mfa.verify`.
This requires an authenticated client for your own identity; the public key or
known user UUID alone is not an authenticated session.

### Completed owner establishment

The operator-only `app_private.operator_establish_owner(uuid, uuid, text, text)`
ceremony completed using the verified existing Auth identity, current AAL2 session
and explicit operator confirmation. Installed forward0068 exempts this permanent
owner from policy assent; other staff and customers retain their requirements.
The database registry binds exactly one active superuser and bootstrap is closed.
Account recovery must preserve that identity and follow [the runbook](RUNBOOK.md).

Live admin sign-in still requires its own configured runtime and native admission:
sign in at `/login`, complete `/mfa` and enter the private workspace. Owner setup
does not establish hosting, Redis, callback or provider readiness. Native role
checks remain authoritative even if a browser displays an account page.

## GitHub and two Netlify sites

The code, blank-credential examples, tests and this guide are versioned. Real
`.env.local` files stay ignored. Tests remain available for verification and are
excluded from production traces/artifacts. See [the separate Netlify deployment
steps](NETLIFY_TWO_SITES.md): admin base `stratum`, public base `stratum-stem`,
both from `main`, with separate domains and environment settings.

### Production configuration after the Netlify sites exist

Use the real HTTPS URLs shown on the two Netlify project dashboards. The labels
**admin origin** and **public origin** below mean those URLs without a trailing
slash or path; they are explanatory labels, not additional environment variables.

1. Connect both Netlify projects to
   `https://github.com/visiontech-25/Stratum-stem`, production branch `main`.
   Set the admin base to `stratum` and public base to `stratum-stem`. Keep the
   application-specific `netlify.toml` build/publish settings. Add the final custom
   domains, if any, before choosing the production origins.
2. Open each project's **Environment variables** settings. Enter each value as
   its actual value, without the dotenv assignment or surrounding quotes. Apply
   the appropriate build/runtime scopes and production context. The public
   `NEXT_PUBLIC_*` values are included at build time, so updating them requires
   a new production build. Keep private admin credentials on the admin project.
3. On the admin project, set `APP_ORIGIN` to the admin HTTPS origin. Keep
   `SUPABASE_URL` pointed to this Supabase project and provide its publishable
   key. Configure the restricted staff DB URL/CA, independent production CSRF
   secret and admin Redis URL/token. Add only the selected workflow's required
   credentials and actual reviewed settings.
4. On the public project, set `NEXT_PUBLIC_APP_ORIGIN` to the public HTTPS
   origin. Configure its Supabase URL/publishable key, independent production
   CSRF secret, isolated Redis URL/token and matching Turnstile site key/secret.
   Use a reviewed production `ACCOUNT_ABUSE_NAMESPACE` rather than the local
   namespace. No admin database, Brevo application API, Paystack or service-role
   credential belongs in this project.
5. For the enabled server-to-server workflows, set public
   `ACCOUNT_CUSTOMER_BACKEND_ORIGIN`, `ACCOUNT_CREDENTIAL_BACKEND_ORIGIN`,
   `ACCOUNT_PAYMENT_BACKEND_ORIGIN`, `ACCOUNT_CHECKOUT_BACKEND_ORIGIN` and
   `INQUIRY_BACKEND_ORIGIN` to the **admin HTTPS origin**. Admin
   `CUSTOMER_BACKEND_ORIGIN`, `CREDENTIAL_BACKEND_ORIGIN`,
   `PAYMENT_CUSTOMER_BACKEND_ORIGIN` and `PAYSTACK_CHECKOUT_BACKEND_ORIGIN`
   also use the admin origin. Their corresponding `*_APP_ORIGIN` values use the
   **public HTTPS origin**. `INQUIRY_PUBLIC_ORIGIN`, `BILLING_PUBLIC_ORIGIN`
   and `CACHE_PUBLIC_ORIGIN` use the public origin. These values are enabled
   workflow prerequisites, not permission to activate every inventory entry.
6. One admin Netlify site with multiple private capabilities must use an actual
   reviewed runtime model. The implemented shared alternative is
   `ADMIN_RUNTIME_MODEL=shared-private`, with genuine
   `ADMIN_SHARED_RUNTIME_REVIEWED`, `ADMIN_DATABASE_TLS_REVIEWED` and
   `ADMIN_PUBLIC_BOUNDARY_REVIEWED` evidence. It does not establish per-function
   secret isolation: shared admin code can access other admin credentials.
   Preserve restricted role grants and the public boundary. Do not simply flip
   these reviews to true or treat separate function bundles as isolation.
7. In Supabase **Authentication → URL Configuration**, replace/add the production
   callback URLs for both sites:
   admin origin plus `/auth/callback`, public origin plus `/auth/callback`, and
   public origin plus `/auth/recovery/callback` when recovery is reviewed.
   Set the Auth Site URL to the intended production public origin. Keep local
   redirects only if continued local testing is intended. Public and admin
   `APP_ORIGIN` values remain separate despite the shared Supabase project.
8. In Google Cloud, retain the project callback
   `https://ualwfecuokvnwpshfudl.supabase.co/auth/v1/callback`. Google redirects
   to Supabase first; Supabase returns to the allowed application callback.
   Review Google OAuth consent/testing/publishing status for the intended users.
9. In Cloudflare Turnstile, allow the actual production domain for the matching
   widget. Check both application Siteverify and Supabase Auth CAPTCHA settings.
   Verify production Proxy/CSP nonce propagation and the trusted client-IP
   boundary on the deployed site. The current parser accepts `x-real-ip` or
   `cf-connecting-ip`; hosting on Netlify alone does not prove that either header
   is trustworthy or available. A compatible trusted ingress arrangement or a
   separately reviewed adapter change is still needed where the platform does
   not supply the current contract. Do not select an unsupported header name.
10. In Supabase, retain/configure Brevo Custom SMTP as described above. In the
    admin Netlify environment, install the verified sender addresses and required
    Brevo transactional API credentials for enabled notice workflows. When
    enabling reviewed provider evidence, Brevo webhook URLs use the admin origin
    plus `/.netlify/functions/inquiry-webhook`,
    `/.netlify/functions/invitation-webhook` or
    `/.netlify/functions/billing-webhook`, with their corresponding dedicated
    custom-header bearer token. Verify exact callback/correlation behavior and
    daily shared quota; do not register every callback or send notices merely
    because endpoint source exists.
11. Deploy the configured production code once the necessary reviews pass. Test
    Google/email callbacks, confirmation/recovery delivery, TOTP, wrong-password
    denial, logout/revocation, customer access and staff permissions at the real
    HTTPS URLs. Check expired/repeated callbacks and rate-limit/ingress denials.
    A successful build or visible sign-in form alone is not evidence of success.
12. Complete the same first-owner ceremony against the existing verified Auth
    identity; deployment does not automatically promote the email. The owner
    procedure, TOTP and genuine staff terms/privacy requirements remain unchanged.
    Normal production admin login then follows admin `/login` → `/mfa` → `/`.

Do not deploy the test scripts as the application. The repository's build checks
may execute tests in the build environment, while production publishes the
Next.js output and declared production functions. The production trace/artifact
checker must report no test files. Never move a real `.env.local` into GitHub
to transfer configuration to Netlify.
