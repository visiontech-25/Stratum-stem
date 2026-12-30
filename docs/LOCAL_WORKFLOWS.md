# Local workflow implementation and remaining activation

Updated 2026-11-15. This checkpoint covers the Stratum websites. Local checks are not evidence of hosted Auth, provider delivery, real money movement or customer erasure.

## Record a completed refund

The owner selected refunds carried out in the merchant/provider account outside the app. Agreeing to refund is not a completed refund. Confirm the outgoing transaction actually returned money to the original customer before recording it.

1. Read the original verified live payment. An unpaid obligation or test-domain transaction cannot be refunded.
2. Check the actual amount, recipient, outgoing reference and return time against the merchant/provider evidence. Use independent staff review; the manual collection reviewer cannot record this refund.
3. In the billing portal, enter the full returned amount in KES minor units, actual return timestamp with timezone, outgoing reference and three distinct private review references. Prepare a fresh own TOTP challenge for that exact command and submit once.
4. Read separately to confirm the retained refund receipt. An ambiguous write stays locked; do not repeat the command or send another transfer because a response was lost.
5. Check the billing sheet using the actual payment/refund dates. The original paid evidence remains. A KES 1,500 collection and a completed KES 1,500 refund produce gross collections of 1,500, refunds of 1,500 and net collections of zero. The refund date can fall in a different reporting period.

The customer sees the returned amount and date; outgoing transaction and staff review references remain private. Recording a refund does not rewrite the original agreement or service period.

Current scope is **one full refund per payment**, recorded manually after actual movement for M-Pesa or a verified live Paystack collection. Partial refunds, multiple refunds and automatic provider refund detection are unfinished. There is no money-sending endpoint.

Forward [0067_completed_refund_accounting.sql](../supabase/migrations/0067_completed_refund_accounting.sql) follows0066/permissions0079. Do not rerun the eight previously applied hosted files. The separate `BILLING_COMPLETED_REFUND_SQL_REVIEWED` and existing `BILLING_REFUND_EVIDENCE_REVIEWED` names refer to genuine reviews, not permission to switch flags on without evidence.

Local native installation and admission/ACL denials passed in `.work/sql-source-install-completed-refund-boundaries.json`:147 production inputs plus10 synthetic inputs;48 existing staff transaction/concurrency cases. The new native assertions exercise denials before payment lookup and helper/table access. They **do not prove a completed-refund COMMIT against a paid native fixture**. Unit tests verify full-refund receipt matching and unchanged payment history; these are separate evidence.

## Privacy, access/export and retention

Existing native workflows support reviewed correction, nine purpose-filtered data scopes, reviewed account-only page release, retention dates/holds and individual resolved support-text redaction. Service closure stops service; it does not erase the account or financial history.

Use this order:

1. Verify the requester and exact current request/customer versions through the existing admitted workflow. Record an opaque private identity-review receipt.
2. Review each custody location below against an approved purpose, lawful basis, retention trigger/date and any hold. No default statutory duration is supplied by the code.
3. For access/export, capture and independently review every page of all nine native scopes, including empty pages, then release the exact digest to the verified account. Follow every returned cursor to its terminal page. Review external processor-held data and disclose omissions or lawful exceptions.
4. For deletion, withdraw optional collection and close service as appropriate. Apply only the existing authorised native redaction operations where due/no-hold checks pass. Broad account erasure is not implemented by those individual redactions. Coordinate Auth, Storage, payment processors, mail, calendar, logs, backups and recipients separately.
5. Preserve immutable financial/legal/audit evidence where required by the actually reviewed policy. A hold or future retention date blocks erasure. Document retained categories, reason, review/expiry date and recall limits in the customer notice.
6. Record actual action/search evidence, then check the manifest below. A planned action, email sent to an operator, closed service or changed status is not evidence of completed erasure.
7. An independent reviewer must reconcile the opaque references with native receipts/provider records and the current request version. Keep the request reviewing while required actions or evidence are missing. There is no new status-only completion command.

| Custody locations | Required evidence |
| --- | --- |
| profile, contacts, consent, acceptance, support, support_events, rights, payments, service_closure | Complete reviewed/released page chain for access/export; actual authorised redaction or reviewed retention exception for deletion |
| auth, storage | Actual account/object operations and session/access checks, or documented absence/retention exception |
| mail, payment_provider, calendar_booking | Processor response/action evidence and lawful financial/communication retention exceptions |
| logs, backups, recipient_copies | Actual custody search; expiry/restore suppression and recall limits disclosed honestly |
| analytics | No attributable per-person history is retained in coarse consented aggregates; review request/log/backup custody separately and record the actual search |

The admin-only [rights-fulfillment.ts](../stratum/src/lib/rights-fulfillment.ts) validator requires all18 custody dispositions, distinct executor/reviewer and identity/policy reviews, actual action timestamps, customer notice evidence, due retention/no hold for erasure, and ordered terminal native disclosure pages.

The manifest contains only opaque private-registry UUID references, page digests, versions, dates and finite dispositions. Include no keys, raw customer data, bearer links or transaction codes. Store the working copy privately within the admin project and exclude it from version control/public uploads.

```powershell
cd "C:\Users\Admin\Desktop\Stratum-stem\stratum"
node scripts/check-rights-fulfillment.mjs private-receipts.json
```

Exit0 means `ready_for_independent_review`,2 means blocked and1 means malformed/refused input. This is a structural evidence check: it contacts no provider, deletes no data and never marks a database request completed. Receipts can be fabricated, so independent verification remains essential. Complete whole-account erasure/fulfillment automation and a reviewed retention schedule remain unfinished.

## Consented analytics

The private audit portal now explicitly reads1,7,14 or31 days of opt-in aggregates, capped by the native reviewed retention. It shows an accessible table with Africa/Nairobi day, coarse page group, descriptive sign-in class, page views and tab activity-window starts. Private presentation uses the existing five-minute, hidden-page and navigation clearing.

Empty rows mean no retained consented measurements; they do not mean zero visitors. Unique people and total traffic remain unavailable. Collection requires the existing genuine privacy/ingress/abuse/test-exclusion reviews and enabled native policy. No policy or environment flag was changed here. Inactive collection still needs independently authorised retention maintenance.

## What can run locally

| Workflow | Local work | External requirement |
| --- | --- | --- |
| Source, types, lint, formatting, synthetic Auth/provider tests | Can run locally | None for synthetic evidence |
| Native SQL | Disposable PostgreSQL installation and bounded transaction tests | Hosted Supabase compatibility, exact grants, restricted credentials/TLS and remaining installation |
| Supabase email/password and Google sign-in | A localhost app can use a configured Supabase project; production hosting is not required for development testing | Actual project/provider accounts, credentials, approved localhost redirect URLs, email delivery and genuine review evidence |
| Paystack checkout/Google Pay | Provider test-mode integration can be exercised with the app locally | Actual merchant configuration and provider/device eligibility; Google Pay is selected through Paystack, not a separate assumed refund API |
| Payment/delivery webhooks | Parsing, signature, rejection and synthetic receipt tests run locally | A provider-reachable HTTPS callback or separately approved tunnel is normally required for actual callbacks |
| Real refunds and external erasure | UI/evidence validation can run locally | Actual merchant/provider/operator actions and verified receipts |
| Netlify/public and private runtime deployment | Production builds and local browser checks | Hosting, domains/TLS, private/public separation and operational configuration review |

Production authentication remains unavailable until its full configuration and reviews are valid. Hosting alone does not complete authentication.

### Local browser sign-in with hot reload

For real provider testing on a trusted workstation only, add `STRATUM_LOCAL_AUTH=staff` to `stratum/.env.development.local` and `STRATUM_LOCAL_AUTH=customer` to `stratum-stem/.env.development.local`. Both files are ignored. Keep normal provider settings in each site's own `.env.local`. Start in separate terminals at the repository root:

```sh
pnpm --dir stratum run dev
pnpm --dir stratum-stem run dev --hostname 127.0.0.1
```

Use `http://127.0.0.1:3001/login` for existing staff and `http://127.0.0.1:3000/login` or `/register` for customers. Do not forward or tunnel these ports. The fixture requires the exact loopback listener reported by Next, the matching application origin, and development mode outside CI/Netlify. If Next no longer supplies `__NEXT_PRIVATE_ORIGIN`, the fixture stays off. Remove the opt-in lines to disable it.

Each `src/lib/local-auth-scope.json` lists the inputs and authentication checks exercised by both local runners. The opted-in customer dev server also reads published plans, contact details, content, FAQs, legal documents and history, media and team profiles using the publishable key and existing host allowlists. Empty results mean there is nothing published; local mode does not create example records. The admin `/setup` page lists which settings reach each tool, not whether the database has granted access.

The dev fixture limits what runtime validators receive, not what Next loads into the process. It does not edit production decisions, issue identities, or enable billing, invitations, profile publishing or recovery. Customer signup sends real confirmation mail. Staff access still requires membership and MFA; customer registration never grants it.

## Guide reconciliation

The active guide and verification checkpoints distinguish current source from historical notes. The preserved original guide remains unchanged. The generated source catalogue checks literal integrity separately from semantic assessment; its pending requirements must not be ticked simply because lint or browser checks pass. Guide-wide semantic review, unavailable legal/insurance material and remaining domain acceptance tests are still open.
