# Environment, Brevo, sign-in and permanent-owner setup

Updated: 2026-11-16. This guide describes the current implementation and the
remaining setup. The database installation is complete; working authentication,
provider delivery and permanent-owner establishment require additional evidence.

## What has been filled

The two `.env.local` files contain the verified nonsecret defaults and preserve
existing credentials. The examples contain 40 nonsecret defaults and 343 review
switches explicitly set to `false`. Missing credentials stay blank. The admin
local file's two obsolete email-provider key names were replaced with
`INQUIRY_BREVO_API_KEY` and `INVITATION_BREVO_API_KEY`; missing example field names
were added to both local files without inventing credentials.

Each app's example and local file now have the same field names, field order and
configuration sections: 421 for admin and 125 for public, with no duplicate
assignments. Saved local values, including multiline credentials, were preserved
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

The current local readiness parsers report these missing values:

| Variable                      | File                      | Where to obtain it                                                                 |
| ----------------------------- | ------------------------- | ---------------------------------------------------------------------------------- |
| `STAFF_RATE_LIMIT_REST_TOKEN` | `stratum/.env.local`      | Upstash: open the supplied Redis database, find REST API, copy its writable token. |
| `ACCOUNT_RATE_LIMIT_REST_URL` | `stratum-stem/.env.local` | Upstash: the endpoint for an independently isolated public Auth rate-limit store.  |

The Supabase foundation values, staff database connection/certificate, both CSRF
secrets and the public account Turnstile entries are present locally. Presence
does not prove that a credential works. Do not replace them unnecessarily or
copy the admin Redis credential into the public site. Provider free-plan limits
and isolation must be checked before creating another resource or paying.
The public `ACCOUNT_RATE_LIMIT_REST_TOKEN` is now present too; its missing URL
must identify the matching public store before the credential can be verified.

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

Reviews also remain pending. `false` means unreviewed and keeps the corresponding
operation disabled. SQL installation alone does not establish callback security,
live session issuance, Redis durability, trusted ingress, MFA or revocation.
Changing every review to `true` would bypass these prerequisites.

## Brevo SMTP for Supabase Auth: step by step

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
| All `*_DATABASE_URL`                                                                                          | Supabase **Connect** supplies the endpoint/database/port. A reviewed operator supplies the password of that capability's restricted LOGIN role. The common staff role is `stratum_admin_login`. Do not copy the default `postgres` connection, migration operator password, another capability's URL or an Auth user password. Verify the selected direct/pooler connection supports the required transaction/role behavior.                                    |
| All `*_DATABASE_CA_PEM`                                                                                       | Supabase database **SSL configuration**: obtain the trusted CA certificate and verify its source. Save its PEM with supported multiline quoting in the private local environment. Hostname and certificate verification stay enabled.                                                                                                                                                                                                                           |
| `INQUIRY_BREVO_API_KEY`, `INVITATION_BREVO_API_KEY`, `BILLING_BREVO_API_KEY`                                  | Brevo **SMTP & API → API Keys**. Create/select the appropriate transactional API credentials. These belong only to the reviewed private admin capabilities. SMTP keys cannot be substituted.                                                                                                                                                                                                                                                                    |
| `INQUIRY_SENDER_EMAIL`, `INVITATION_SENDER_EMAIL`, `BILLING_SENDER_EMAIL`                                     | Brevo **Senders, Domains & Dedicated IPs → Senders**. Use a verified sender matching the workflow's organization-contact setting. These remain blank until the actual verified address is confirmed.                                                                                                                                                                                                                                                            |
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

## Enable sign-in in the correct order

1. Save the two currently missing Redis values listed above and verify the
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
6. Start each local app from its own folder with `npm run dev`. Use the exact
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
The first permanent owner uses the separate operator procedure below.

## TOTP and the first permanent superuser

The live read-only check on 2026-11-16 confirmed the intended email is verified.
There are currently no verified TOTP factors, no current AAL2 sessions, no
effective staff terms/privacy documents or acknowledgements, and no permanent
owner. Bootstrap is still open. The intended profile name is `visiontech'org`.

TOTP is the short-lived code generated by an authenticator app from your personal
enrollment secret, usually six digits changing about every 30 seconds. Supabase
CLI login and an email confirmation do not enroll a TOTP factor.

### Your authenticator steps

1. Install Google Authenticator or Microsoft Authenticator on your phone.
2. During the independently authenticated, operator-reviewed first-owner setup,
   request a new **TOTP** factor for your existing verified Supabase identity.
   Supabase must generate the enrollment QR; a random QR or another account's
   factor cannot be used.
3. In your authenticator, choose **Add account → Scan QR code**, then scan that
   personal enrollment QR shown locally. If the flow supplies a manual setup key,
   enter it privately in the authenticator rather than sending it in chat.
4. Enter the currently displayed code into the enrollment verification flow.
   Successful challenge/verification marks the factor verified and establishes
   AAL2 on that same live session. A code can expire; use the next current code
   when appropriate, without inventing success or bypassing verification.
5. Keep the enrollment secret/QR and any recovery material private. On later admin
   sign-ins, open the authenticator and enter the current code at the MFA step.

**The current staff-enrollment page cannot bootstrap the first owner.** It
requires existing protected staff membership or an authorized pending invitation.
The general `/mfa` admission page is also not an initial-owner wizard. There is
no currently implemented one-click first-owner enrollment/terms wizard. A reviewed
operator must arrange the supported own-identity Auth enrollment and genuine
initial policy acknowledgement; these pending steps are not completed by this guide.

See [Supabase's official TOTP enrollment guide](https://supabase.com/docs/guides/auth/auth-mfa/totp).
Its supported SDK flow is `auth.mfa.enroll({ factorType: 'totp' })`, display the
returned `totp.qr_code` locally, then `auth.mfa.challenge` and `auth.mfa.verify`.
This requires an authenticated client for your own identity; the public key or
known user UUID alone is not an authenticated session.

### Permanent-owner operator steps

1. Independently verify that the signed/live Auth identity belongs to
   `visiontech072025@gmail.com`, preserving its existing verified Auth UUID.
   Do not create a replacement identity or promote by email matching alone.
2. Prepare genuine approved staff terms and privacy documents; let this actual
   identity explicitly acknowledge the effective documents. Operator/bootstrap
   setup is needed because ordinary staff publication requires existing authority.
   Do not insert invented assent, sample legal text or backdated acknowledgements.
3. Complete the own TOTP enrollment above and independently verify the current
   same-session signed/live AAL2 evidence. Record the actual Auth session UUID
   privately for the ceremony, never tokens/passwords in chat or Git.
4. Prepare a real nonsecret operator review reference and the intended display
   name. Execute the already installed
   `app_private.operator_establish_owner(uuid, uuid, text, text)` only through the
   reviewed operator/bootstrap transaction, using the verified identity UUID,
   verified current session UUID, name and genuine review reference.
   Do not expose this call as an application endpoint or run the installer again.
5. Check that exactly one permanent-owner registry entry and one active
   `superuser` profile exist for that identity, and bootstrap is closed.
   The existing invariant intentionally prevents routine replacement of the owner.
6. Establish a fresh staff admission after the ceremony; then sign in at the
   admin `/login`, complete `/mfa` and enter the private workspace. Native role
   checks remain authoritative even if a browser displays an account page.

Owner establishment was **not executed** during this environment/UI update.
The user's real MFA and genuine policy acknowledgement are still needed.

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
