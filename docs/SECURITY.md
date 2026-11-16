# Stratum Stem security boundaries

This document records the source design and residual risks for the two applications. It is not a penetration-test report or proof of deployed isolation. The active build guide controls scope; `RUNBOOK.md` describes operator response and `DATA_INVENTORY.md` describes purpose/custody boundaries.

## Trusted decisions

Public/customer and staff identities share a supported Auth provider but have independent application admission. Auth metadata, a supplied UUID/email, a public AAL2 token, UI visibility and a cookie's presence do not establish private staff authority. Native current membership, exact delegation, session lifetime/revocation, target rules and fresh own-factor evidence authorize protected operations.

The permanent owner keeps the same established Auth UUID. Ordinary active cofounders share guide-authorized operations; only the permanent owner manages other cofounders. No enrollment, invite, recovery, bulk edit, history revert, Auth deletion or database cascade may replace/demote/deactivate that owner.

Browser inputs, provider responses/callbacks, headers, remote content and retained external references are untrusted at their boundaries. Fixed routes, strict bounded schemas, verified TLS, explicit same-origin/CSRF defenses and acknowledged native receipts remain necessary even when a request comes from the intended UI.

## Capability separation

- Public artifacts contain public-safe independent contracts and bounded projections, never private backend source or privileged provider/database authority.
- The admin repository owns backend function source. Isolated mode retains its original rejection rules; the owner-approved shared private admin alternative requires separate explicit runtime/TLS/public-boundary reviews. A compromised shared handler could access other admin credentials. Source placement, narrow parser outputs and routes do not prove process isolation; see `IOT_SETUP.md` for the model and exact review names.
- Runtime database roles are separate from migration/bootstrap owners and have only reviewed fixed operation signatures. No direct private Data API/table access or broad-key fallback is permitted.
- Provider callbacks, checkout, mail delivery, credential mutation, cache invalidation and customer/staff operations retain distinct credentials, budgets and review gates.
- Required gates remain off until genuine evidence is supplied. A missing feature returns unavailable/denied; it must not report fake payment, permission, health or sensor success.

## Sensitive failures and presentation

Generic HTTP errors must not echo credentials, cookies, provider bodies, customer messages, payment codes or private stacks. Private responses use no-store/noindex/no-referrer protections; cache/CDN/deployment behavior still requires actual verification.

Private controllers clear captured presentation on their defined expiry, hidden/navigation and authority-failure boundaries. Uncertain writes retain their lock until explicit authoritative reconciliation. Aborting a browser request does not undo a remote operation; clearing a cookie does not revoke a server session.

Payment activation depends on independently verified actual evidence and original immutable policy/price/method/period. Mail provider acceptance is separate from inbox delivery. Neither a redirect nor an API success message authorizes payment activation, repeated initialization, replacement payment or refund sending.

The live showcase is admin-configured and read-only. MQTT is deliberately unavailable. A published widget layout is not a device connection; a stale/missing/out-of-range reading is unavailable. Future actuation needs a separately reviewed command capability and actual hardware safety evidence.

## Operational prerequisites

Verify actual independent build/runtime/artifact boundaries, restricted deployments, scoped secrets, hosted TLS/ACL/RLS, current-factor/session behavior, native commit/concurrency/replay invariants and relevant provider limits before enabling each capability. Dependency and secret scanning results must refer to the exact reviewed build.

Use the restricted organization incident record for reports and contact the privately maintained authorized operator. No verified security contact, disclosure mailbox, emergency roster or legal reporting deadline has been supplied in this repository. Do not publish private reports in general support or a public issue.

The owner selected operator-only same-UUID recovery; its runbook is authored but the operator proof, native/provider behavior and recovery exercise remain unverified. Safaricom is selected for Buy Goods; its exact API evidence contract remains open. Paystack is selected for Google Pay on its existing hosted card checkout, with separate default-off initiation/presentation reviews. Card/token/Google-password handling stays in the provider payment screen; existing native verification and uncertain-attempt locks remain. Actual merchant/wallet/payment/refund behavior is unverified. Intended-identity provisioning, complete rights/retention handling, one private calendar, visit collection, actual downstream health ingestion/alerts and physical rig operation remain incomplete or externally gated. Local liveness endpoints inspect no protected workflow; the one-shot probe does not send alerts.

Infrastructure owners, compromised runtimes/accounts, trusted operators acting maliciously, provider outages and copies already released to recipients remain residual risks. The application cannot claim attack-proof security or guaranteed erasure of all copies.
