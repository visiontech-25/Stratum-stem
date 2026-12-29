# Runtime review decisions

Nonsecret decisions now live in each application’s `src/lib/runtime-reviews.json`, outside its environment files. Values are JSON booleans. Existing decisions were preserved; a false value keeps its workflow disabled. Change a decision only after verifying its named prerequisite and linked consumer.

Restart local applications after changing this file; production changes require a reviewed deployment. Legacy `*_REVIEWED` environment entries have no effect in development or production. Credentials and public deployment keys remain in the [environment reference](ENV_VARIABLE_REFERENCE.md).

This appendix retains the previous review explanations. The consumer code also declares additional disabled decisions for specialized integrations.

## Review flags

Each decision records verified prerequisites; it is not a credential. The
[evidence guide](ENV_VARIABLE_REFERENCE.md#review-flags) explains what to check
for SQL, authentication, MFA, delivery, payments and publication. Verify the
linked consumer and the [activation checklist](VERIFICATION_NEXT_STEPS.md)
before changing a JSON boolean to true. Synthetic tests alone do not verify a
live provider, database permission or delivery.

## Admin review decisions

### Shared Supabase connection

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### Owned manual payments

| Decision                                            | Purpose                                          | Evidence                                                                                                                        | Consumer                                                                         |
| --------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `PAYMENT_CUSTOMER_PROCESS_ISOLATION_REVIEWED`       | Review payment customer process isolation.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_INGRESS_REVIEWED`                 | Review payment customer ingress.                 | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_SQL_REVIEWED`                     | Review payment customer sql.                     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_SIGNED_IDENTITY_REVIEWED`         | Review payment customer signed identity.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_AUTH_SESSION_REVIEWED`            | Review payment customer auth session.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_TLS_REVIEWED`                     | Review payment customer tls.                     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_BUDGET_REVIEWED`                  | Review payment customer budget.                  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_SESSION_FENCE_REVIEWED`           | Review payment customer session fence.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_LEGAL_SAFEGUARDING_REVIEWED`      | Review payment customer legal safeguarding.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_RETENTION_REVIEWED`               | Review payment customer retention.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                                |
| `PAYMENT_CUSTOMER_POLICY_REVIEWED`                  | Review payment customer policy.                  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_OBLIGATION_SQL_REVIEWED`          | Review payment customer obligation sql.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_BILLING_PROJECTION_SQL_REVIEWED`  | Review payment customer billing projection sql.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_PAYSTACK_PROJECTION_SQL_REVIEWED` | Review payment customer paystack projection sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_LIFECYCLE_SQL_REVIEWED`           | Review payment customer lifecycle sql.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_NATIVE_POLICY_SQL_REVIEWED`       | Review payment customer native policy sql.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_RECEIPT_PREFERENCES_SQL_REVIEWED` | Review payment customer receipt preferences sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_OVERDUE_EVIDENCE_SQL_REVIEWED`    | Review payment customer overdue evidence sql.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_TRANSFER_RESOLUTION_SQL_REVIEWED` | Review payment customer transfer resolution sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_REMINDERS_SQL_REVIEWED`           | Review payment customer reminders sql.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |
| `PAYMENT_CUSTOMER_REMINDERS_PRIVACY_REVIEWED`       | Review payment customer reminders privacy.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/payment-customer-configuration.ts) |

### Billing and reconciliation

| Decision                                    | Purpose                                  | Evidence                                                                                                                        | Consumer                                                                         |
| ------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `BILLING_SQL_REVIEWED`                      | Review billing sql.                      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_SHEET_COSTS_REVIEWED`              | Review billing sheet costs.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_PROCESS_ISOLATION_REVIEWED`        | Review billing process isolation.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_MFA_BINDING_REVIEWED`              | Review billing mfa binding.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_TILL_RECONCILIATION_REVIEWED`      | Review billing till reconciliation.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_CONFLICT_REVIEWED`                 | Review billing conflict.                 | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_PERIOD_POLICY_REVIEWED`            | Review billing period policy.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_NOTICE_REVIEWED`                   | Review billing notice.                   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_OWNED_PROJECTION_SQL_REVIEWED`     | Review billing owned projection sql.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_PROVIDER_ACTIVATION_SQL_REVIEWED`  | Review billing provider activation sql.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_LIFECYCLE_PROJECTION_SQL_REVIEWED` | Review billing lifecycle projection sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_SETTINGS_SQL_REVIEWED`             | Review billing settings sql.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_RECEIPT_PREFERENCES_SQL_REVIEWED`  | Review billing receipt preferences sql.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_LATE_TRANSFER_SQL_REVIEWED`        | Review billing late transfer sql.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_LATE_TRANSFER_POLICY_REVIEWED`     | Review billing late transfer policy.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_TRANSFER_RESOLUTION_SQL_REVIEWED`  | Review billing transfer resolution sql.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_REFUND_POLICY_REVIEWED`            | Review billing refund policy.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_REFUND_EVIDENCE_REVIEWED`          | Review billing refund evidence.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_BREVO_CONTRACT_REVIEWED`           | Review billing brevo contract.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_PROVIDER_CORRELATION_REVIEWED`     | Review billing provider correlation.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_EMAIL_REVIEWED`                    | Review billing email.                    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_SENDER_DOMAIN_REVIEWED`            | Review billing sender domain.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_SENDER_ALIGNMENT_REVIEWED`         | Review billing sender alignment.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_FREE_EMAIL_REVIEWED`               | Review billing free email.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_RECEIPT_PREFERENCES_REVIEWED`      | Review billing receipt preferences.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_REMINDERS_SQL_REVIEWED`            | Review billing reminders sql.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_REMINDERS_PRIVACY_REVIEWED`        | Review billing reminders privacy.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_REMINDERS_PLATFORM_REVIEWED`       | Review billing reminders platform.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_REMINDERS_SCHEDULE_REVIEWED`       | Review billing reminders schedule.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |

### Billing email delivery

| Decision                                            | Purpose                                          | Evidence                                                                                                                        | Consumer                                                                         |
| --------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `BILLING_DELIVERY_EVIDENCE_PROJECTION_SQL_REVIEWED` | Review billing delivery evidence projection sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)                      |
| `BILLING_DELIVERY_EVIDENCE_SQL_REVIEWED`            | Review billing delivery evidence sql.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_DELIVERY_SQL_REVIEWED`                     | Review billing delivery sql.                     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_DELIVERY_PROCESS_ISOLATION_REVIEWED`       | Review billing delivery process isolation.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_DELIVERY_DISPATCH_REVIEWED`                | Review billing delivery dispatch.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |
| `BILLING_DELIVERY_BUDGET_REVIEWED`                  | Review billing delivery budget.                  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-delivery-configuration.ts) |

### Billing email callbacks

| Decision                                          | Purpose                                        | Evidence                                                                                                                        | Consumer                                                                         |
| ------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `BILLING_EVIDENCE_SQL_REVIEWED`                   | Review billing evidence sql.                   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |
| `BILLING_EVIDENCE_PROCESS_ISOLATION_REVIEWED`     | Review billing evidence process isolation.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |
| `BILLING_EVIDENCE_BREVO_CONTRACT_REVIEWED`        | Review billing evidence brevo contract.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |
| `BILLING_EVIDENCE_WEBHOOK_REVIEWED`               | Review billing evidence webhook.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |
| `BILLING_EVIDENCE_CORRELATION_REVIEWED`           | Review billing evidence correlation.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |
| `BILLING_EVIDENCE_BUDGET_REVIEWED`                | Review billing evidence budget.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |
| `BILLING_EVIDENCE_REMINDERS_SQL_REVIEWED`         | Review billing evidence reminders sql.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |
| `BILLING_EVIDENCE_REMINDERS_CORRELATION_REVIEWED` | Review billing evidence reminders correlation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/billing-evidence-configuration.ts) |

### Paystack account

| Decision                              | Purpose                            | Evidence                                                                                                                        | Consumer                                                                 |
| ------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PAYSTACK_ACCOUNT_METHODS_REVIEWED`   | Review paystack account methods.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_FREE_OPERATIONS_REVIEWED`   | Review paystack free operations.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_PROVIDER_CONTRACT_REVIEWED` | Review paystack provider contract. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |

### Paystack checkout

| Decision                                        | Purpose                                      | Evidence                                                                                                                        | Consumer                                                                 |
| ----------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PAYSTACK_CHECKOUT_SQL_REVIEWED`                | Review paystack checkout sql.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_CHECKOUT_PROCESS_ISOLATION_REVIEWED`  | Review paystack checkout process isolation.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_CHECKOUT_AGREEMENT_REVIEWED`          | Review paystack checkout agreement.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_CHECKOUT_RECOVERY_REVIEWED`           | Review paystack checkout recovery.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_CHECKOUT_NATIVE_POLICY_SQL_REVIEWED`  | Review paystack checkout native policy sql.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_CHECKOUT_INGRESS_REVIEWED`            | Review paystack checkout ingress.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |
| `PAYSTACK_CHECKOUT_SIGNED_IDENTITY_REVIEWED`    | Review paystack checkout signed identity.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |
| `PAYSTACK_CHECKOUT_AUTH_SESSION_REVIEWED`       | Review paystack checkout auth session.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |
| `PAYSTACK_CHECKOUT_TLS_REVIEWED`                | Review paystack checkout tls.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |
| `PAYSTACK_CHECKOUT_BUDGET_REVIEWED`             | Review paystack checkout budget.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |
| `PAYSTACK_CHECKOUT_SESSION_FENCE_REVIEWED`      | Review paystack checkout session fence.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |
| `PAYSTACK_CHECKOUT_LEGAL_SAFEGUARDING_REVIEWED` | Review paystack checkout legal safeguarding. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |
| `PAYSTACK_CHECKOUT_RETENTION_REVIEWED`          | Review paystack checkout retention.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                        |

### Paystack callbacks

| Decision                                      | Purpose                                    | Evidence                                                                                                                        | Consumer                                                                 |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PAYSTACK_WEBHOOK_SQL_REVIEWED`               | Review paystack webhook sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_WEBHOOK_PROCESS_ISOLATION_REVIEWED` | Review paystack webhook process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_WEBHOOK_SIGNATURE_REVIEWED`         | Review paystack webhook signature.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_WEBHOOK_EVENT_CONTRACT_REVIEWED`    | Review paystack webhook event contract.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |
| `PAYSTACK_WEBHOOK_BUDGET_REVIEWED`            | Review paystack webhook budget.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/paystack-configuration.ts) |

### Private audit

| Decision                           | Purpose                         | Evidence                                                                                                                        | Consumer                                                  |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `AUDIT_SQL_REVIEWED`               | Review audit sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/audit-runtime-configuration.ts) |
| `AUDIT_PROCESS_ISOLATION_REVIEWED` | Review audit process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/audit-runtime-configuration.ts) |
| `AUDIT_REDACTION_REVIEWED`         | Review audit redaction.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/audit-runtime-configuration.ts) |

### Published content

| Decision                               | Purpose                             | Evidence                                                                                                                        | Consumer                                                    |
| -------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `CONTENT_SQL_REVIEWED`                 | Review content sql.                 | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/content-runtime-configuration.ts) |
| `CONTENT_PROCESS_ISOLATION_REVIEWED`   | Review content process isolation.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/content-runtime-configuration.ts) |
| `CONTENT_MFA_BINDING_REVIEWED`         | Review content mfa binding.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/content-runtime-configuration.ts) |
| `CONTENT_PUBLICATION_REVIEWED`         | Review content publication.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/content-runtime-configuration.ts) |
| `CONTENT_PORTFOLIO_MEDIA_SQL_REVIEWED` | Review content portfolio media sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/content-runtime-configuration.ts) |

### Cache invalidation

| Decision                          | Purpose                        | Evidence                                                                                                                        | Consumer                                                             |
| --------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `CACHE_INVALIDATION_SQL_REVIEWED` | Review cache invalidation sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/contact-settings-runtime-configuration.ts) |

### Published cache dispatch

| Decision                                    | Purpose                                  | Evidence                                                                                                                        | Consumer                                                                           |
| ------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `CACHE_DELIVERY_PROCESS_ISOLATION_REVIEWED` | Review cache delivery process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/cache-invalidation-configuration.ts) |
| `CACHE_DELIVERY_REVIEWED`                   | Review cache delivery.                   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/cache-invalidation-configuration.ts) |
| `CACHE_DELIVERY_ABUSE_REVIEWED`             | Review cache delivery abuse.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/cache-invalidation-configuration.ts) |
| `CACHE_DELIVERY_FREE_BUDGET_REVIEWED`       | Review cache delivery free budget.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/cache-invalidation-configuration.ts) |

### Organization contact settings

| Decision                                | Purpose                              | Evidence                                                                                                                        | Consumer                                                             |
| --------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `SETTINGS_SQL_REVIEWED`                 | Review settings sql.                 | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/billing-runtime-configuration.ts)          |
| `SETTINGS_PROCESS_ISOLATION_REVIEWED`   | Review settings process isolation.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/contact-settings-runtime-configuration.ts) |
| `SETTINGS_MFA_BINDING_REVIEWED`         | Review settings mfa binding.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/contact-settings-runtime-configuration.ts) |
| `SETTINGS_CONTACT_PUBLICATION_REVIEWED` | Review settings contact publication. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/contact-settings-runtime-configuration.ts) |

### Frequently asked questions

| Decision                          | Purpose                        | Evidence                                                                                                                        | Consumer                                                |
| --------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `FAQ_SQL_REVIEWED`                | Review faq sql.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/faq-runtime-configuration.ts) |
| `FAQ_PROCESS_ISOLATION_REVIEWED`  | Review faq process isolation.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/faq-runtime-configuration.ts) |
| `FAQ_MFA_BINDING_REVIEWED`        | Review faq mfa binding.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/faq-runtime-configuration.ts) |
| `FAQ_PUBLICATION_REVIEWED`        | Review faq publication.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/faq-runtime-configuration.ts) |
| `FAQ_HISTORY_REVERT_SQL_REVIEWED` | Review faq history revert sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/faq-runtime-configuration.ts) |
| `FAQ_HISTORY_REVERT_REVIEWED`     | Review faq history revert.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/faqs/page.tsx)                |

### Inquiry intake, confirmations and staff handling

| Decision                                      | Purpose                                    | Evidence                                                                                                                        | Consumer                                                                |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `INQUIRY_SQL_REVIEWED`                        | Review inquiry sql.                        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_RETENTION_REVIEWED`                  | Review inquiry retention.                  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_INTAKE_PROCESS_ISOLATION_REVIEWED`   | Review inquiry intake process isolation.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                       |
| `INQUIRY_STAFF_PROCESS_ISOLATION_REVIEWED`    | Review inquiry staff process isolation.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                       |
| `INQUIRY_DELIVERY_PROCESS_ISOLATION_REVIEWED` | Review inquiry delivery process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                       |
| `INQUIRY_MFA_BINDING_REVIEWED`                | Review inquiry mfa binding.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_INGRESS_REVIEWED`                    | Review inquiry ingress.                    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_ABUSE_REVIEWED`                      | Review inquiry abuse.                      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_CONTACT_CONFIRMATION_REVIEWED`       | Review inquiry contact confirmation.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_DELIVERY_DISPATCH_REVIEWED`          | Review inquiry delivery dispatch.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/inquiry-delivery-dispatch.ts)                 |
| `INQUIRY_EMAIL_REVIEWED`                      | Review inquiry email.                      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/inquiry-delivery-dispatch.ts)                 |
| `INQUIRY_SENDER_DOMAIN_REVIEWED`              | Review inquiry sender domain.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/inquiry-delivery-dispatch.ts)                 |
| `INQUIRY_SENDER_ALIGNMENT_REVIEWED`           | Review inquiry sender alignment.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/inquiry-delivery-dispatch.ts)                 |
| `INQUIRY_FREE_EMAIL_REVIEWED`                 | Review inquiry free email.                 | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/inquiry-delivery-dispatch.ts)                 |
| `INQUIRY_BREVO_CONTRACT_REVIEWED`             | Review inquiry brevo contract.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_EVIDENCE_PRIVACY_SQL_REVIEWED`       | Review inquiry evidence privacy sql.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/inquiry-configuration.ts) |
| `INQUIRY_PROVIDER_EVIDENCE_REVIEWED`          | Review inquiry provider evidence.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/inquiry-delivery-dispatch.ts)                 |
| `INQUIRY_WEBHOOK_REVIEWED`                    | Review inquiry webhook.                    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/inquiry-delivery-dispatch.ts)                 |
| `INQUIRY_PRIVACY_OPERATIONS_REVIEWED`         | Review inquiry privacy operations.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/inquiries/page.tsx)                           |

### Admin origin

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### Admin sign-in and admission

| Decision                               | Purpose                             | Evidence                                                                                                                        | Consumer                                                  |
| -------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `STAFF_AUTH_SCHEMA_REVIEWED`           | Review staff auth schema.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_AUTH_ISSUANCE_REVIEWED`         | Review staff auth issuance.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_SIGNED_MFA_PROVENANCE_REVIEWED` | Review staff signed mfa provenance. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_AUTH_DISPATCH_REVIEWED`         | Review staff auth dispatch.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_OAUTH_COMPLETION_REVIEWED`      | Review staff oauth completion.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_TLS_ISOLATION_REVIEWED`         | Review staff tls isolation.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_ABUSE_CONTROLS_REVIEWED`        | Review staff abuse controls.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_AUTH_REVOCATION_REVIEWED`       | Review staff auth revocation.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-runtime-configuration.ts) |
| `STAFF_PAGE_ADMISSION_REVIEWED`        | Review staff page admission.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-page-admission.ts)        |

### Staff legal notices

| Decision                                 | Purpose                               | Evidence                                                                                                                        | Consumer                                                |
| ---------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `STAFF_LEGAL_SQL_REVIEWED`               | Review staff legal sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-legal-configuration.ts) |
| `STAFF_LEGAL_PROCESS_ISOLATION_REVIEWED` | Review staff legal process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-legal-configuration.ts) |
| `STAFF_LEGAL_MFA_BINDING_REVIEWED`       | Review staff legal mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-legal-configuration.ts) |
| `STAFF_LEGAL_PUBLICATION_REVIEWED`       | Review staff legal publication.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-legal-configuration.ts) |
| `STAFF_LEGAL_RETIREMENT_REVIEWED`        | Review staff legal retirement.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-legal-configuration.ts) |

### Staff invitation authoring

| Decision                                   | Purpose                                 | Evidence                                                                                                                        | Consumer                                                                            |
| ------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `INVITATION_SQL_REVIEWED`                  | Review invitation sql.                  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-configuration.ts)                              |
| `INVITATION_PROCESS_ISOLATION_REVIEWED`    | Review invitation process isolation.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-configuration.ts)                              |
| `INVITATION_MFA_BINDING_REVIEWED`          | Review invitation mfa binding.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-configuration.ts)                              |
| `INVITATION_OWNER_AUTHORITY_REVIEWED`      | Review invitation owner authority.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-configuration.ts)                              |
| `INVITATION_ENVELOPE_REVIEWED`             | Review invitation envelope.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-configuration.ts)                              |
| `INVITATION_EMAIL_REVIEWED`                | Review invitation email.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_SENDER_DOMAIN_REVIEWED`        | Review invitation sender domain.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_SENDER_ALIGNMENT_REVIEWED`     | Review invitation sender alignment.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_FREE_EMAIL_REVIEWED`           | Review invitation free email.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_PROVIDER_EVIDENCE_REVIEWED`    | Review invitation provider evidence.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_WEBHOOK_REVIEWED`              | Review invitation webhook.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_RECIPIENT_ACCEPTANCE_REVIEWED` | Review invitation recipient acceptance. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-acceptance-configuration.ts)                   |
| `INVITATION_BREVO_CONTRACT_REVIEWED`       | Review invitation brevo contract.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_PENDING_ENROLLMENT_REVIEWED`   | Review invitation pending enrollment.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-acceptance-configuration.ts)                   |

### Staff invitation emails

| Decision                                         | Purpose                                       | Evidence                                                                                                                        | Consumer                                                                            |
| ------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `INVITATION_DELIVERY_SQL_REVIEWED`               | Review invitation delivery sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-configuration.ts)                              |
| `INVITATION_DELIVERY_PROCESS_ISOLATION_REVIEWED` | Review invitation delivery process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |
| `INVITATION_DELIVERY_DISPATCH_REVIEWED`          | Review invitation delivery dispatch.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/invitation-delivery-configuration.ts) |

### Staff invitation acceptance

| Decision                                           | Purpose                                         | Evidence                                                                                                                        | Consumer                                                          |
| -------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `INVITATION_ACCEPTANCE_SQL_REVIEWED`               | Review invitation acceptance sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-acceptance-configuration.ts) |
| `INVITATION_ACCEPTANCE_PROCESS_ISOLATION_REVIEWED` | Review invitation acceptance process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-acceptance-configuration.ts) |
| `INVITATION_ACCEPTANCE_MFA_BINDING_REVIEWED`       | Review invitation acceptance mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/invitation-acceptance-configuration.ts) |

### Privacy rights requests

| Decision                                | Purpose                              | Evidence                                                                                                                        | Consumer                                                                 |
| --------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `RIGHTS_SQL_REVIEWED`                   | Review rights sql.                   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_PROCESS_ISOLATION_REVIEWED`     | Review rights process isolation.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_MFA_BINDING_REVIEWED`           | Review rights mfa binding.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_TRIAGE_REVIEWED`                | Review rights triage.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_CORRECTION_SQL_REVIEWED`        | Review rights correction sql.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_CORRECTION_REVIEWED`            | Review rights correction.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/rights/page.tsx)                               |
| `RIGHTS_DATA_PAGES_SQL_REVIEWED`        | Review rights data pages sql.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/rights/page.tsx)                               |
| `RIGHTS_DATA_PAGES_REVIEWED`            | Review rights data pages.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/rights/page.tsx)                               |
| `RIGHTS_CONTACT_PAYMENT_SQL_REVIEWED`   | Review rights contact payment sql.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_CONTACT_PAYMENT_REVIEWED`       | Review rights contact payment.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `RIGHTS_ACCOUNT_RELEASE_SQL_REVIEWED`   | Review rights account release sql.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_ACCOUNT_RELEASE_REVIEWED`       | Review rights account release.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/rights/page.tsx)                               |
| `RIGHTS_RETENTION_SQL_REVIEWED`         | Review rights retention sql.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_RETENTION_REVIEWED`             | Review rights retention.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/rights/page.tsx)                               |
| `RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED` | Review rights support redaction sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/rights-configuration.ts)                       |
| `RIGHTS_SUPPORT_REDACTION_REVIEWED`     | Review rights support redaction.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/rights/page.tsx)                               |

### Customer support

| Decision                             | Purpose                           | Evidence                                                                                                                        | Consumer                                            |
| ------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `SUPPORT_SQL_REVIEWED`               | Review support sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/support-configuration.ts) |
| `SUPPORT_PROCESS_ISOLATION_REVIEWED` | Review support process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/support-configuration.ts) |
| `SUPPORT_MFA_BINDING_REVIEWED`       | Review support mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/support-configuration.ts) |
| `SUPPORT_HANDLING_REVIEWED`          | Review support handling.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/support-configuration.ts) |

### Customer eligibility

| Decision                                          | Purpose                                        | Evidence                                                                                                                        | Consumer                                                         |
| ------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `CUSTOMER_ELIGIBILITY_SQL_REVIEWED`               | Review customer eligibility sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/customer-eligibility-configuration.ts) |
| `CUSTOMER_ELIGIBILITY_PROCESS_ISOLATION_REVIEWED` | Review customer eligibility process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/customer-eligibility-configuration.ts) |
| `CUSTOMER_ELIGIBILITY_MFA_BINDING_REVIEWED`       | Review customer eligibility mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/customer-eligibility-configuration.ts) |
| `CUSTOMER_ELIGIBILITY_ADULT_REVIEW_REVIEWED`      | Review customer eligibility adult review.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/customer-eligibility-configuration.ts) |

### Staff membership

| Decision                            | Purpose                          | Evidence                                                                                                                        | Consumer                                           |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `MEMBER_SQL_REVIEWED`               | Review member sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/member-configuration.ts) |
| `MEMBER_PROCESS_ISOLATION_REVIEWED` | Review member process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/member-configuration.ts) |
| `MEMBER_MFA_BINDING_REVIEWED`       | Review member mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/member-configuration.ts) |
| `MEMBER_OWNER_AUTHORITY_REVIEWED`   | Review member owner authority.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/member-configuration.ts) |

### Staff session reconciliation

| Decision                                          | Purpose                                        | Evidence                                                                                                                        | Consumer                                                         |
| ------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `STAFF_RECONCILIATION_SQL_REVIEWED`               | Review staff reconciliation sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-reconciliation-configuration.ts) |
| `STAFF_RECONCILIATION_PROCESS_ISOLATION_REVIEWED` | Review staff reconciliation process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-reconciliation-configuration.ts) |
| `STAFF_RECONCILIATION_OWN_SESSION_REVIEWED`       | Review staff reconciliation own session.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-reconciliation-configuration.ts) |

### Staff authenticator enrollment

| Decision                                      | Purpose                                    | Evidence                                                                                                                        | Consumer                                                     |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `STAFF_ENROLLMENT_SQL_REVIEWED`               | Review staff enrollment sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-enrollment-configuration.ts) |
| `STAFF_ENROLLMENT_PROCESS_ISOLATION_REVIEWED` | Review staff enrollment process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-enrollment-configuration.ts) |
| `STAFF_ENROLLMENT_AUTH_REVIEWED`              | Review staff enrollment auth.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-enrollment-configuration.ts) |
| `STAFF_ENROLLMENT_INITIAL_FACTOR_REVIEWED`    | Review staff enrollment initial factor.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-enrollment-configuration.ts) |

### Staff policy acceptance

| Decision                                  | Purpose                                | Evidence                                                                                                                        | Consumer                                                 |
| ----------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `STAFF_POLICY_SQL_REVIEWED`               | Review staff policy sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-policy-configuration.ts) |
| `STAFF_POLICY_PROCESS_ISOLATION_REVIEWED` | Review staff policy process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-policy-configuration.ts) |
| `STAFF_POLICY_MFA_BINDING_REVIEWED`       | Review staff policy mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-policy-configuration.ts) |
| `STAFF_POLICY_ACCEPTANCE_REVIEWED`        | Review staff policy acceptance.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/staff-policy-configuration.ts) |

### Customer account backend

| Decision                               | Purpose                             | Evidence                                                                                                                        | Consumer                                                                 |
| -------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `CUSTOMER_PROCESS_ISOLATION_REVIEWED`  | Review customer process isolation.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_INGRESS_REVIEWED`            | Review customer ingress.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_SQL_REVIEWED`                | Review customer sql.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_SIGNED_IDENTITY_REVIEWED`    | Review customer signed identity.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_AUTH_SESSION_REVIEWED`       | Review customer auth session.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_TLS_REVIEWED`                | Review customer tls.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_BUDGET_REVIEWED`             | Review customer budget.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_SESSION_FENCE_REVIEWED`      | Review customer session fence.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_LEGAL_SAFEGUARDING_REVIEWED` | Review customer legal safeguarding. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_RETENTION_REVIEWED`          | Review customer retention.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_HISTORY_REVIEWED`            | Review customer history.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_SUPPORT_THREAD_REVIEWED`     | Review customer support thread.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_RIGHTS_HISTORY_REVIEWED`     | Review customer rights history.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |
| `CUSTOMER_RIGHTS_DELIVERY_REVIEWED`    | Review customer rights delivery.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/customer-configuration.ts) |

### Customer credential operations

| Decision                                 | Purpose                               | Evidence                                                                                                                        | Consumer                                                                   |
| ---------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `CREDENTIAL_PROCESS_ISOLATION_REVIEWED`  | Review credential process isolation.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_INGRESS_REVIEWED`            | Review credential ingress.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_SQL_REVIEWED`                | Review credential sql.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_SIGNED_IDENTITY_REVIEWED`    | Review credential signed identity.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_AUTH_SESSION_REVIEWED`       | Review credential auth session.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_TLS_REVIEWED`                | Review credential tls.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_BUDGET_REVIEWED`             | Review credential budget.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_SESSION_FENCE_REVIEWED`      | Review credential session fence.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_RETENTION_REVIEWED`          | Review credential retention.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_RECEIPT_CAPABILITY_REVIEWED` | Review credential receipt capability. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_PUBLIC_EXCLUSIONS_REVIEWED`  | Review credential public exclusions.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                          |
| `CREDENTIAL_RECOVERY_REVIEWED`           | Review credential recovery.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/server/backend/security/credential-configuration.ts) |

### Published images and videos

| Decision                               | Purpose                             | Evidence                                                                                                                        | Consumer                                                    |
| -------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `MEDIA_SQL_REVIEWED`                   | Review media sql.                   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/content-runtime-configuration.ts) |
| `MEDIA_PROCESS_ISOLATION_REVIEWED`     | Review media process isolation.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/media-runtime-configuration.ts)   |
| `MEDIA_MFA_BINDING_REVIEWED`           | Review media mfa binding.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/media-runtime-configuration.ts)   |
| `MEDIA_PUBLICATION_REVIEWED`           | Review media publication.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/media-runtime-configuration.ts)   |
| `MEDIA_PUBLIC_IDENTITIES_SQL_REVIEWED` | Review media public identities sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/media-runtime-configuration.ts)   |
| `MEDIA_HISTORY_REVERT_SQL_REVIEWED`    | Review media history revert sql.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/media-runtime-configuration.ts)   |
| `MEDIA_HISTORY_REVERT_REVIEWED`        | Review media history revert.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/app/media/[portal]/page.tsx)          |

### Published team profiles

| Decision                             | Purpose                           | Evidence                                                                                                                        | Consumer                                                    |
| ------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `PROFILE_SQL_REVIEWED`               | Review profile sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/profile-runtime-configuration.ts) |
| `PROFILE_PROCESS_ISOLATION_REVIEWED` | Review profile process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/profile-runtime-configuration.ts) |
| `PROFILE_MFA_BINDING_REVIEWED`       | Review profile mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/profile-runtime-configuration.ts) |
| `PROFILE_PUBLICATION_REVIEWED`       | Review profile publication.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/profile-runtime-configuration.ts) |

### Academy plans

| Decision                          | Purpose                        | Evidence                                                                                                                        | Consumer                                                 |
| --------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `PLAN_SQL_REVIEWED`               | Review plan sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/plan-runtime-configuration.ts) |
| `PLAN_PROCESS_ISOLATION_REVIEWED` | Review plan process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/plan-runtime-configuration.ts) |
| `PLAN_MFA_BINDING_REVIEWED`       | Review plan mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/plan-runtime-configuration.ts) |
| `PLAN_PUBLICATION_REVIEWED`       | Review plan publication.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/plan-runtime-configuration.ts) |

### Published legal documents

| Decision                           | Purpose                         | Evidence                                                                                                                        | Consumer                                                  |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `LEGAL_SQL_REVIEWED`               | Review legal sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/legal-runtime-configuration.ts) |
| `LEGAL_AUDIENCE_SQL_REVIEWED`      | Review legal audience sql.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/legal-runtime-configuration.ts) |
| `LEGAL_PROCESS_ISOLATION_REVIEWED` | Review legal process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/legal-runtime-configuration.ts) |
| `LEGAL_MFA_BINDING_REVIEWED`       | Review legal mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/legal-runtime-configuration.ts) |
| `LEGAL_PUBLICATION_REVIEWED`       | Review legal publication.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/legal-runtime-configuration.ts) |
| `LEGAL_RETIREMENT_REVIEWED`        | Review legal retirement.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/legal-runtime-configuration.ts) |

### Native customer policy

| Decision                            | Purpose                          | Evidence                                                                                                                        | Consumer                                                   |
| ----------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `POLICY_SQL_REVIEWED`               | Review policy sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/policy-runtime-configuration.ts) |
| `POLICY_PROCESS_ISOLATION_REVIEWED` | Review policy process isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/policy-runtime-configuration.ts) |
| `POLICY_MFA_BINDING_REVIEWED`       | Review policy mfa binding.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/policy-runtime-configuration.ts) |
| `POLICY_PUBLICATION_REVIEWED`       | Review policy publication.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/policy-runtime-configuration.ts) |
| `POLICY_RETIREMENT_REVIEWED`        | Review policy retirement.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/policy-runtime-configuration.ts) |
| `POLICY_SAFEGUARDING_REVIEWED`      | Review policy safeguarding.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/policy-runtime-configuration.ts) |

### Health probe ingestion

The operator probe also uses `HEALTH_MONITOR_TARGETS_REVIEWED` to approve the two
HTTPS origins and `HEALTH_PROBE_RECORDING_REVIEWED` to approve retaining sanitized
samples. Both default to false, preserving the previously disabled behavior;
setting an environment review variable cannot enable this script.

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### IoT administration and reading

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### Visit statistics

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### Private runtime model

| Decision                         | Purpose                       | Evidence                                                                                                                        | Consumer                                             |
| -------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `ADMIN_SHARED_RUNTIME_REVIEWED`  | Review admin shared runtime.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/admin-runtime-boundary.ts) |
| `ADMIN_DATABASE_TLS_REVIEWED`    | Review admin database tls.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/admin-runtime-boundary.ts) |
| `ADMIN_PUBLIC_BOUNDARY_REVIEWED` | Review admin public boundary. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum/src/lib/admin-runtime-boundary.ts) |

## Public review decisions

### Owned payment forwarding

| Decision                                       | Purpose                                     | Evidence                                                                                                                        | Consumer                                                            |
| ---------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `ACCOUNT_PAYMENT_CONTRACT_REVIEWED`            | Review account payment contract.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_INGRESS_REVIEWED`             | Review account payment ingress.             | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_BACKEND_ISOLATION_REVIEWED`   | Review account payment backend isolation.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_SQL_REVIEWED`                 | Review account payment sql.                 | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_POLICY_REVIEWED`              | Review account payment policy.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_BILLING_PROJECTION_REVIEWED`  | Review account payment billing projection.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_PAYSTACK_PROJECTION_REVIEWED` | Review account payment paystack projection. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_LIFECYCLE_REVIEWED`           | Review account payment lifecycle.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_NATIVE_POLICY_REVIEWED`       | Review account payment native policy.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_RECEIPT_PREFERENCES_REVIEWED` | Review account payment receipt preferences. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_OVERDUE_EVIDENCE_REVIEWED`    | Review account payment overdue evidence.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_TRANSFER_RESOLUTION_REVIEWED` | Review account payment transfer resolution. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_REMINDERS_SQL_REVIEWED`       | Review account payment reminders sql.       | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |
| `ACCOUNT_PAYMENT_REMINDERS_PRIVACY_REVIEWED`   | Review account payment reminders privacy.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/payment-forwarding-configuration.ts) |

### Checkout forwarding

| Decision                                      | Purpose                                    | Evidence                                                                                                                        | Consumer                                                             |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `ACCOUNT_CHECKOUT_CONTRACT_REVIEWED`          | Review account checkout contract.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/checkout-forwarding-configuration.ts) |
| `ACCOUNT_CHECKOUT_INGRESS_REVIEWED`           | Review account checkout ingress.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/checkout-forwarding-configuration.ts) |
| `ACCOUNT_CHECKOUT_BACKEND_ISOLATION_REVIEWED` | Review account checkout backend isolation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/checkout-forwarding-configuration.ts) |
| `ACCOUNT_CHECKOUT_SQL_REVIEWED`               | Review account checkout sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/checkout-forwarding-configuration.ts) |
| `ACCOUNT_CHECKOUT_ACCOUNT_METHODS_REVIEWED`   | Review account checkout account methods.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/checkout-forwarding-configuration.ts) |
| `ACCOUNT_CHECKOUT_RECOVERY_REVIEWED`          | Review account checkout recovery.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/checkout-forwarding-configuration.ts) |
| `ACCOUNT_CHECKOUT_NATIVE_POLICY_REVIEWED`     | Review account checkout native policy.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/checkout-forwarding-configuration.ts) |

### Published content

| Decision                       | Purpose                     | Evidence                                                                                                                        | Consumer                                                 |
| ------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `PUBLIC_CONTENT_READ_REVIEWED` | Review public content read. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-content-reader.ts) |
| `PUBLIC_CONTENT_SQL_REVIEWED`  | Review public content sql.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-content-reader.ts) |

### Portfolio media

| Decision                              | Purpose                            | Evidence                                                                                                                        | Consumer                                                 |
| ------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `PUBLIC_PORTFOLIO_MEDIA_SQL_REVIEWED` | Review public portfolio media sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-content-reader.ts) |

### Published cache invalidation

| Decision                             | Purpose                           | Evidence                                                                                                                        | Consumer                                                    |
| ------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `PUBLIC_CACHE_INVALIDATION_REVIEWED` | Review public cache invalidation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-revalidation-http.ts) |
| `PUBLIC_CACHE_ADAPTER_REVIEWED`      | Review public cache adapter.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-revalidation-http.ts) |
| `PUBLIC_CACHE_ABUSE_REVIEWED`        | Review public cache abuse.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-revalidation-http.ts) |
| `PUBLIC_CACHE_FREE_BUDGET_REVIEWED`  | Review public cache free budget.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-revalidation-http.ts) |

### Published contact settings

| Decision                                        | Purpose                                      | Evidence                                                                                                                        | Consumer                                                            |
| ----------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `PUBLIC_CONTACT_SETTINGS_PROJECTION_REVIEWED`   | Review public contact settings projection.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-contact-settings-contract.ts) |
| `PUBLIC_CONTACT_SETTINGS_PRESENTATION_REVIEWED` | Review public contact settings presentation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-contact-settings-contract.ts) |

### Published FAQ

| Decision                           | Purpose                         | Evidence                                                                                                                        | Consumer                                               |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `PUBLIC_FAQ_PROJECTION_REVIEWED`   | Review public faq projection.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-faq-contract.ts) |
| `PUBLIC_FAQ_PRESENTATION_REVIEWED` | Review public faq presentation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-faq-contract.ts) |

### Public inquiries

| Decision                                | Purpose                              | Evidence                                                                                                                        | Consumer                                                 |
| --------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `INQUIRY_PUBLIC_REVIEWED`               | Review inquiry public.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |
| `INQUIRY_PRESENTATION_REVIEWED`         | Review inquiry presentation.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |
| `INQUIRY_PRIVACY_REVIEWED`              | Review inquiry privacy.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |
| `INQUIRY_ABUSE_REVIEWED`                | Review inquiry abuse.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |
| `INQUIRY_NETWORK_INGRESS_REVIEWED`      | Review inquiry network ingress.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |
| `INQUIRY_INGRESS_REVIEWED`              | Review inquiry ingress.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |
| `INQUIRY_RETENTION_REVIEWED`            | Review inquiry retention.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |
| `INQUIRY_CONTACT_CONFIRMATION_REVIEWED` | Review inquiry contact confirmation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/inquiry-configuration.ts) |

### Inquiry CAPTCHA

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### Public foundation

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### Other published settings

| Decision                             | Purpose                           | Evidence                                                                                                                        | Consumer                                                 |
| ------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `PUBLIC_PLAN_PROJECTION_REVIEWED`    | Review public plan projection.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-plan-contract.ts)  |
| `PUBLIC_PLAN_PRESENTATION_REVIEWED`  | Review public plan presentation.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-plan-contract.ts)  |
| `PUBLIC_LEGAL_PROJECTION_REVIEWED`   | Review public legal projection.   | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-legal-contract.ts) |
| `PUBLIC_LEGAL_PRESENTATION_REVIEWED` | Review public legal presentation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-legal-contract.ts) |
| `PUBLIC_LEGAL_HISTORY_REVIEWED`      | Review public legal history.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-legal-reader.ts)   |

### Account CAPTCHA

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |

### Customer sign-in and registration

| Decision                                   | Purpose                                 | Evidence                                                                                                                        | Consumer                                                           |
| ------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `ACCOUNT_AUTH_CONFIGURATION_REVIEWED`      | Review account auth configuration.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_SIGNED_IDENTITY_REVIEWED`         | Review account signed identity.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_PKCE_REDIRECTS_REVIEWED`          | Review account pkce redirects.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_TURNSTILE_REVIEWED`               | Review account turnstile.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_ABUSE_CONTROLS_REVIEWED`          | Review account abuse controls.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_NETWORK_INGRESS_REVIEWED`         | Review account network ingress.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_AUTH_REVOCATION_REVIEWED`         | Review account auth revocation.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_SESSION_FENCES_REVIEWED`          | Review account session fences.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-runtime-configuration.ts)   |
| `ACCOUNT_INITIATION_PRESENTATION_REVIEWED` | Review account initiation presentation. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-initiation-presentation.ts) |

### Customer account forwarding

| Decision                                       | Purpose                                     | Evidence                                                                                                                        | Consumer                                                             |
| ---------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `ACCOUNT_CUSTOMER_CONTRACT_REVIEWED`           | Review account customer contract.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/customer-forwarding-configuration.ts) |
| `ACCOUNT_CUSTOMER_INGRESS_REVIEWED`            | Review account customer ingress.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/customer-forwarding-configuration.ts) |
| `ACCOUNT_CUSTOMER_BACKEND_ISOLATION_REVIEWED`  | Review account customer backend isolation.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/customer-forwarding-configuration.ts) |
| `ACCOUNT_CUSTOMER_SQL_REVIEWED`                | Review account customer sql.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/customer-forwarding-configuration.ts) |
| `ACCOUNT_CUSTOMER_LEGAL_SAFEGUARDING_REVIEWED` | Review account customer legal safeguarding. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/customer-forwarding-configuration.ts) |
| `ACCOUNT_CUSTOMER_REVOCATION_REVIEWED`         | Review account customer revocation.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/customer-forwarding-configuration.ts) |
| `ACCOUNT_CUSTOMER_HISTORY_REVIEWED`            | Review account customer history.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/app/account/page.tsx)                     |
| `ACCOUNT_CUSTOMER_SUPPORT_THREAD_REVIEWED`     | Review account customer support thread.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/app/account/page.tsx)                     |
| `ACCOUNT_CUSTOMER_RIGHTS_HISTORY_REVIEWED`     | Review account customer rights history.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/app/account/page.tsx)                     |
| `ACCOUNT_CUSTOMER_RIGHTS_DELIVERY_REVIEWED`    | Review account customer rights delivery.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/app/account/page.tsx)                     |

### Credential forwarding

| Decision                                         | Purpose                                       | Evidence                                                                                                                        | Consumer                                          |
| ------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `ACCOUNT_CREDENTIAL_CONTRACT_REVIEWED`           | Review account credential contract.           | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_INGRESS_REVIEWED`            | Review account credential ingress.            | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_BACKEND_ISOLATION_REVIEWED`  | Review account credential backend isolation.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_SQL_REVIEWED`                | Review account credential sql.                | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_PROVIDER_PASSWORD_REVIEWED`  | Review account credential provider password.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_PUBLIC_EXCLUSIONS_REVIEWED`  | Review account credential public exclusions.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_RECEIPT_CAPABILITY_REVIEWED` | Review account credential receipt capability. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_REVOCATION_REVIEWED`         | Review account credential revocation.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_RETENTION_REVIEWED`          | Review account credential retention.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |
| `ACCOUNT_CREDENTIAL_ACTION_BINDING_REVIEWED`     | Review account credential action binding.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field |

### Password recovery

| Decision                                      | Purpose                                    | Evidence                                                                                                                        | Consumer                                                           |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `ACCOUNT_RECOVERY_PRESENTATION_REVIEWED`      | Review account recovery presentation.      | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/account-initiation-presentation.ts) |
| `ACCOUNT_RECOVERY_CONTRACT_REVIEWED`          | Review account recovery contract.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                  |
| `ACCOUNT_RECOVERY_PKCE_REVIEWED`              | Review account recovery pkce.              | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                  |
| `ACCOUNT_RECOVERY_PROVIDER_REVIEWED`          | Review account recovery provider.          | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                  |
| `ACCOUNT_RECOVERY_SIGNED_OTP_REVIEWED`        | Review account recovery signed otp.        | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                  |
| `ACCOUNT_RECOVERY_SQL_REVIEWED`               | Review account recovery sql.               | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                  |
| `ACCOUNT_RECOVERY_PUBLIC_EXCLUSIONS_REVIEWED` | Review account recovery public exclusions. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                  |
| `ACCOUNT_RECOVERY_RETENTION_REVIEWED`         | Review account recovery retention.         | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | Related capability parser; prefix-projected field                  |

### Published showcase media

| Decision                               | Purpose                             | Evidence                                                                                                                        | Consumer                                                 |
| -------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `PUBLIC_MEDIA_PROJECTION_REVIEWED`     | Review public media projection.     | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-media-contract.ts) |
| `PUBLIC_MEDIA_IDENTITIES_SQL_REVIEWED` | Review public media identities sql. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-media-contract.ts) |
| `PUBLIC_MEDIA_PRIVACY_CSP_REVIEWED`    | Review public media privacy csp.    | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-media-contract.ts) |

### Published team profiles

| Decision                           | Purpose                         | Evidence                                                                                                                        | Consumer                                                |
| ---------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `PUBLIC_TEAM_PROJECTION_REVIEWED`  | Review public team projection.  | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-team-contract.ts) |
| `PUBLIC_TEAM_PRIVACY_CSP_REVIEWED` | Review public team privacy csp. | Exact `false` until the named prerequisite has evidence; exact `true` after verification. See [review evidence](#review-flags). | [code](../stratum-stem/src/lib/public-team-contract.ts) |

### Retained legacy local setting

| Decision | Purpose | Evidence | Consumer |
| -------- | ------- | -------- | -------- |
