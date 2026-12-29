# Remaining environment values

Current names-only checklist updated on 2026-11-18. No credential values are recorded here.

The entries below are a historical snapshot. On 2026-11-19 the owner confirmed
the previously missing Upstash values, and both local inventories were synchronized
with their examples. The known public Turnstile site key is now included. Current
names-only diagnostics found no missing sign-in fields, but Auth/security reviews
remain pending. Use [the full variable reference](ENV_VARIABLE_REFERENCE.md) and
the private readiness diagnostic for current requirements.
The approved 2026-11-19 cleanup moved nonsecret review decisions to each site's
`src/lib/runtime-reviews.json`; counts below belong to the older snapshot.
Current environment inventories contain 176 admin and 39 public fields.

The shared database endpoint and public CA are already populated once in both admin environment files. Existing staff and staff-legal LOGIN username/password pairs are preserved. Other database LOGIN passwords were not present and cannot be inferred; configure the corresponding restricted database account before entering its credentials.

These names apply both locally and on Netlify. Enter private values only in the matching ignored .env.local or the matching Netlify site's environment settings. Use actual HTTPS site origins on Netlify; the examples' 127.0.0.1 origins are local defaults. Only configure the workflows you intend to enable.

Supabase sign-in and account creation use its existing Brevo Custom SMTP settings. Preserve them. Application inquiry confirmations, invitations and billing/payment reconciliation notices use the restored `INQUIRY_BREVO_API_KEY`, `INVITATION_BREVO_API_KEY` and `BILLING_BREVO_API_KEY` fields in the private admin configuration. Generate transactional keys in Brevo **SMTP & API → API Keys** and enter them locally or in the admin Netlify secret settings. SMTP passwords are different credentials. Keys alone do not enable automatic delivery; keep delivery reviews false until sender, contract, quota and runtime verification passes.

SQL capability grants are separate from the shared connection. One database can contain multiple restricted LOGIN accounts. The names below need the provisioned LOGIN account for that workflow, including the pooler project suffix where required, and that account's password. Do not repeat the staff credentials across unrelated accounts.

## Admin Netlify site: stratum

122 blank fields; 256 review switches are not enabled. Review switches require real evidence for the selected workflow, not a credential or an automatic true value.

| Database fields still blank                                                        | What to enter                                                                     |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `AUDIT_DATABASE_PASSWORD`<br>`AUDIT_DATABASE_USER`                                 | Provisioned restricted LOGIN username and its password for AUDIT.                 |
| `BILLING_DATABASE_PASSWORD`<br>`BILLING_DATABASE_USER`                             | Provisioned restricted LOGIN username and its password for BILLING.               |
| `BILLING_DELIVERY_DATABASE_PASSWORD`<br>`BILLING_DELIVERY_DATABASE_USER`           | Provisioned restricted LOGIN username and its password for BILLING_DELIVERY.      |
| `BILLING_EVIDENCE_DATABASE_PASSWORD`<br>`BILLING_EVIDENCE_DATABASE_USER`           | Provisioned restricted LOGIN username and its password for BILLING_EVIDENCE.      |
| `CACHE_DELIVERY_DATABASE_PASSWORD`<br>`CACHE_DELIVERY_DATABASE_USER`               | Provisioned restricted LOGIN username and its password for CACHE_DELIVERY.        |
| `CONTENT_DATABASE_PASSWORD`<br>`CONTENT_DATABASE_USER`                             | Provisioned restricted LOGIN username and its password for CONTENT.               |
| `CREDENTIAL_DATABASE_PASSWORD`<br>`CREDENTIAL_DATABASE_USER`                       | Provisioned restricted LOGIN username and its password for CREDENTIAL.            |
| `CUSTOMER_DATABASE_PASSWORD`<br>`CUSTOMER_DATABASE_USER`                           | Provisioned restricted LOGIN username and its password for CUSTOMER.              |
| `CUSTOMER_ELIGIBILITY_DATABASE_PASSWORD`<br>`CUSTOMER_ELIGIBILITY_DATABASE_USER`   | Provisioned restricted LOGIN username and its password for CUSTOMER_ELIGIBILITY.  |
| `FAQ_DATABASE_PASSWORD`<br>`FAQ_DATABASE_USER`                                     | Provisioned restricted LOGIN username and its password for FAQ.                   |
| `HEALTH_INGEST_DATABASE_PASSWORD`<br>`HEALTH_INGEST_DATABASE_USER`                 | Provisioned restricted LOGIN username and its password for HEALTH_INGEST.         |
| `INQUIRY_DELIVERY_DATABASE_PASSWORD`<br>`INQUIRY_DELIVERY_DATABASE_USER`           | Provisioned restricted LOGIN username and its password for INQUIRY_DELIVERY.      |
| `INQUIRY_INTAKE_DATABASE_PASSWORD`<br>`INQUIRY_INTAKE_DATABASE_USER`               | Provisioned restricted LOGIN username and its password for INQUIRY_INTAKE.        |
| `INQUIRY_STAFF_DATABASE_PASSWORD`<br>`INQUIRY_STAFF_DATABASE_USER`                 | Provisioned restricted LOGIN username and its password for INQUIRY_STAFF.         |
| `INVITATION_ACCEPTANCE_DATABASE_PASSWORD`<br>`INVITATION_ACCEPTANCE_DATABASE_USER` | Provisioned restricted LOGIN username and its password for INVITATION_ACCEPTANCE. |
| `INVITATION_DATABASE_PASSWORD`                                                     | Password for the already-entered restricted LOGIN username for INVITATION.        |
| `INVITATION_DELIVERY_DATABASE_PASSWORD`<br>`INVITATION_DELIVERY_DATABASE_USER`     | Provisioned restricted LOGIN username and its password for INVITATION_DELIVERY.   |
| `IOT_ADMIN_DATABASE_PASSWORD`<br>`IOT_ADMIN_DATABASE_USER`                         | Provisioned restricted LOGIN username and its password for IOT_ADMIN.             |
| `IOT_READER_DATABASE_PASSWORD`<br>`IOT_READER_DATABASE_USER`                       | Provisioned restricted LOGIN username and its password for IOT_READER.            |
| `LEGAL_DATABASE_PASSWORD`<br>`LEGAL_DATABASE_USER`                                 | Provisioned restricted LOGIN username and its password for LEGAL.                 |
| `MEDIA_DATABASE_PASSWORD`<br>`MEDIA_DATABASE_USER`                                 | Provisioned restricted LOGIN username and its password for MEDIA.                 |
| `MEMBER_DATABASE_PASSWORD`<br>`MEMBER_DATABASE_USER`                               | Provisioned restricted LOGIN username and its password for MEMBER.                |
| `PAYMENT_CUSTOMER_DATABASE_PASSWORD`<br>`PAYMENT_CUSTOMER_DATABASE_USER`           | Provisioned restricted LOGIN username and its password for PAYMENT_CUSTOMER.      |
| `PAYSTACK_CHECKOUT_DATABASE_PASSWORD`<br>`PAYSTACK_CHECKOUT_DATABASE_USER`         | Provisioned restricted LOGIN username and its password for PAYSTACK_CHECKOUT.     |
| `PAYSTACK_WEBHOOK_DATABASE_PASSWORD`<br>`PAYSTACK_WEBHOOK_DATABASE_USER`           | Provisioned restricted LOGIN username and its password for PAYSTACK_WEBHOOK.      |
| `PLAN_DATABASE_PASSWORD`<br>`PLAN_DATABASE_USER`                                   | Provisioned restricted LOGIN username and its password for PLAN.                  |
| `POLICY_DATABASE_PASSWORD`<br>`POLICY_DATABASE_USER`                               | Provisioned restricted LOGIN username and its password for POLICY.                |
| `PROFILE_DATABASE_PASSWORD`<br>`PROFILE_DATABASE_USER`                             | Provisioned restricted LOGIN username and its password for PROFILE.               |
| `RIGHTS_DATABASE_PASSWORD`<br>`RIGHTS_DATABASE_USER`                               | Provisioned restricted LOGIN username and its password for RIGHTS.                |
| `SETTINGS_DATABASE_PASSWORD`<br>`SETTINGS_DATABASE_USER`                           | Provisioned restricted LOGIN username and its password for SETTINGS.              |
| `STAFF_ENROLLMENT_DATABASE_PASSWORD`<br>`STAFF_ENROLLMENT_DATABASE_USER`           | Provisioned restricted LOGIN username and its password for STAFF_ENROLLMENT.      |
| `STAFF_POLICY_DATABASE_PASSWORD`<br>`STAFF_POLICY_DATABASE_USER`                   | Provisioned restricted LOGIN username and its password for STAFF_POLICY.          |
| `STAFF_RECONCILIATION_DATABASE_PASSWORD`<br>`STAFF_RECONCILIATION_DATABASE_USER`   | Provisioned restricted LOGIN username and its password for STAFF_RECONCILIATION.  |
| `SUPPORT_DATABASE_PASSWORD`<br>`SUPPORT_DATABASE_USER`                             | Provisioned restricted LOGIN username and its password for SUPPORT.               |
| `VISITS_DATABASE_PASSWORD`<br>`VISITS_DATABASE_USER`                               | Provisioned restricted LOGIN username and its password for VISITS.                |

| Other field still blank                  | What to enter                                                                                                                                                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BILLING_BREVO_API_KEY`                  | Brevo **SMTP & API → API Keys**: transactional API key for billing and payment reconciliation notices; enter privately in admin settings.                                           |
| `BILLING_DELIVERY_DAILY_LIMIT`           | Reviewed daily email allocation within the real Brevo allowance; integer from 1 to 100000.                                                                                          |
| `BILLING_DELIVERY_KEY`                   | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `BILLING_PROVIDER_CORRELATION_SECRET`    | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `BILLING_PUBLIC_ORIGIN`                  | Actual public/customer Netlify HTTPS origin for this workflow, without a path or trailing slash.                                                                                    |
| `BILLING_SENDER_EMAIL`                   | Brevo-verified sender address matching this workflow's organisation contact email.                                                                                                  |
| `BILLING_WEBHOOK_TOKEN`                  | New independent random application token (32 random bytes as 43 base64url characters); set the same token in the corresponding Brevo webhook header.                                |
| `CACHE_DELIVERY_KEY`                     | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `CACHE_PUBLIC_ORIGIN`                    | Actual public/customer Netlify HTTPS origin for this workflow, without a path or trailing slash.                                                                                    |
| `CACHE_REVALIDATE_SECRET`                | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `CREDENTIAL_APP_ORIGIN`                  | Actual public/customer Netlify HTTPS origin for this workflow, without a path or trailing slash.                                                                                    |
| `CREDENTIAL_BACKEND_ORIGIN`              | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `CREDENTIAL_BUDGET_SECRET`               | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `CREDENTIAL_INGRESS_KEY`                 | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `CREDENTIAL_PUBLIC_FENCE_SECRET`         | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `CREDENTIAL_RECEIPT_SECRET`              | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `CREDENTIAL_SUPABASE_PUBLISHABLE_KEY`    | The same project's publishable key from Supabase Project Settings → API Keys; never a secret or service-role key.                                                                   |
| `CUSTOMER_APP_ORIGIN`                    | Actual public/customer Netlify HTTPS origin for this workflow, without a path or trailing slash.                                                                                    |
| `CUSTOMER_BACKEND_ORIGIN`                | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `CUSTOMER_BUDGET_SECRET`                 | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `CUSTOMER_INGRESS_KEY`                   | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `CUSTOMER_PUBLIC_FENCE_SECRET`           | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `INQUIRY_BUDGET_SECRET`                  | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `INQUIRY_DELIVERY_KEY`                   | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `INQUIRY_INGRESS_KEY`                    | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `INQUIRY_PROVIDER_CORRELATION_SECRET`    | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `INQUIRY_SENDER_EMAIL`                   | Brevo-verified sender address matching this workflow's organisation contact email.                                                                                                  |
| `INQUIRY_BREVO_API_KEY`                  | Brevo **SMTP & API → API Keys**: transactional API key for inquiry confirmations; enter privately in admin settings.                                                                |
| `INQUIRY_WEBHOOK_TOKEN`                  | New independent random application token (32 random bytes as 43 base64url characters); set the same token in the corresponding Brevo webhook header.                                |
| `INVITATION_DELIVERY_KEY`                | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `INVITATION_ENVELOPE_KEY`                | New independent 32-byte encryption key, encoded as exactly 43 canonical base64url characters; use the same key in invitation creation and delivery.                                 |
| `INVITATION_PROVIDER_CORRELATION_SECRET` | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `INVITATION_SENDER_EMAIL`                | Brevo-verified sender address matching this workflow's organisation contact email.                                                                                                  |
| `INVITATION_BREVO_API_KEY`               | Brevo **SMTP & API → API Keys**: transactional API key for staff invitations; enter privately in admin settings.                                                                    |
| `INVITATION_WEBHOOK_TOKEN`               | New independent random application token (32 random bytes as 43 base64url characters); set the same token in the corresponding Brevo webhook header.                                |
| `MEDIA_IMAGE_HOSTS`                      | Comma-separated approved hostnames only, without https:// or paths; match the workflow's publication allowlist.                                                                     |
| `PAYMENT_CUSTOMER_APP_ORIGIN`            | Actual public/customer Netlify HTTPS origin for this workflow, without a path or trailing slash.                                                                                    |
| `PAYMENT_CUSTOMER_BACKEND_ORIGIN`        | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `PAYMENT_CUSTOMER_BUDGET_SECRET`         | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `PAYMENT_CUSTOMER_INGRESS_KEY`           | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `PAYMENT_CUSTOMER_POLICY_JSON`           | Leave blank: native reviewed policy publication is authoritative.                                                                                                                   |
| `PAYMENT_CUSTOMER_PUBLIC_FENCE_SECRET`   | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `PAYSTACK_API_SECRET`                    | Paystack merchant dashboard secret key matching PAYSTACK_DOMAIN (currently test). This is a payment credential, unrelated to Brevo SMTP.                                            |
| `PAYSTACK_CHECKOUT_APP_ORIGIN`           | Actual public/customer Netlify HTTPS origin for this workflow, without a path or trailing slash.                                                                                    |
| `PAYSTACK_CHECKOUT_BACKEND_ORIGIN`       | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `PAYSTACK_CHECKOUT_BUDGET_SECRET`        | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `PAYSTACK_CHECKOUT_CHANNELS_JSON`        | JSON array of enabled merchant channels, using card and/or mobile_money without duplicates; enable only verified merchant methods.                                                  |
| `PAYSTACK_CHECKOUT_INGRESS_KEY`          | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `PAYSTACK_CHECKOUT_PUBLIC_FENCE_SECRET`  | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `PAYSTACK_WEBHOOK_SIGNATURE_MODE`        | The enabled provider contract: modern or legacy. Confirm the actual contract before entering a value.                                                                               |
| `PAYSTACK_WEBHOOK_SIGNING_SECRETS_JSON`  | For modern mode, JSON array of one or two actual Paystack webhook signing secrets; legacy mode uses PAYSTACK_API_SECRET.                                                            |
| `PROFILE_IMAGE_HOSTS`                    | Comma-separated approved hostnames only, without https:// or paths; match the workflow's publication allowlist.                                                                     |
| `PROFILE_LINK_HOSTS`                     | Comma-separated approved hostnames only, without https:// or paths; match the workflow's publication allowlist.                                                                     |

## Public Netlify site: stratum-stem

18 blank fields; 87 review switches are not enabled. Review switches require real evidence for the selected workflow, not a credential or an automatic true value.

| Other field still blank                  | What to enter                                                                                                                                                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCOUNT_CHECKOUT_BACKEND_ORIGIN`        | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `ACCOUNT_CHECKOUT_INGRESS_KEY`           | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `ACCOUNT_CREDENTIAL_BACKEND_ORIGIN`      | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `ACCOUNT_CREDENTIAL_INGRESS_KEY`         | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `ACCOUNT_CUSTOMER_BACKEND_ORIGIN`        | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `ACCOUNT_CUSTOMER_INGRESS_KEY`           | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `ACCOUNT_PAYMENT_BACKEND_ORIGIN`         | Actual admin Netlify HTTPS origin, without a path or trailing slash; do not substitute a local HTTP URL in HTTPS-only account parsers.                                              |
| `ACCOUNT_PAYMENT_INGRESS_KEY`            | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `INQUIRY_CSRF_SECRET`                    | New independent random application secret (32 random bytes as 43 base64url characters); keep it private in this application's local/Netlify environment.                            |
| `INQUIRY_INGRESS_KEY`                    | New independent random application key (32 random bytes as 43 base64url characters); the corresponding public forwarding variable and admin receiver must match.                    |
| `NEXT_PUBLIC_INQUIRY_TURNSTILE_SITE_KEY` | The matching Cloudflare Turnstile widget's public site key, with actual application hostnames allowed.                                                                              |
| `PUBLIC_CONTACT_LOCATION`                | Approved organisation location/address; no more than 160 characters.                                                                                                                |
| `PUBLIC_CONTACT_PHONE`                   | Approved organisation phone number, with country code; no more than 24 characters.                                                                                                  |
| `PUBLIC_MEDIA_IMAGE_HOSTS`               | Comma-separated approved hostnames only, without https:// or paths; match the workflow's publication allowlist.                                                                     |
| `PUBLIC_REVALIDATE_SECRET`               | New independent random application secret (32 random bytes as 43 base64url characters); share only with its corresponding verifier/dispatcher, never reuse an unrelated credential. |
| `PUBLIC_TEAM_IMAGE_HOSTS`                | Comma-separated approved hostnames only, without https:// or paths; match the workflow's publication allowlist.                                                                     |
| `PUBLIC_TEAM_LINK_HOSTS`                 | Comma-separated approved hostnames only, without https:// or paths; match the workflow's publication allowlist.                                                                     |
| `PUBLIC_WHATSAPP_URL`                    | Approved HTTPS wa.me chat, api.whatsapp.com/send link or chat.whatsapp.com group invite.                                                                                            |
