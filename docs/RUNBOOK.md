# Stratum Stem operator runbook

Current2026-11-15 workflow details and limits are in [LOCAL_WORKFLOWS.md](LOCAL_WORKFLOWS.md): actual completed full-refund recording, the18-location privacy evidence check, consented analytics and local versus external prerequisites. Older dated source-only notes below are historical; use [VERIFICATION_NEXT_STEPS.md](VERIFICATION_NEXT_STEPS.md) for current verification. No source/test result authorizes a real refund transfer, customer erasure or unverified review-flag activation.

This runbook covers the two existing applications and their admin-owned isolated backend functions. It describes operator procedures; it has not been exercised against hosting, Auth, payments, the database or hardware. Follow the active build guide for authorization and review requirements. A recorded source check is not evidence that a live recovery or external action succeeded.

## Before an operational change

- Identify the affected app, isolated function, device or provider account and the responsible operator.
- Record the approved purpose, affected capability, start time and intended verification in the restricted incident record.
- Use the established restricted secret manager. Record variable names and credential versions only; never put values, bearer links, cookies, payment codes or private customer data in this file, screenshots or logs.
- Preserve the last known deployed revision and relevant sanitized evidence. Do not reset Git, delete an application cache, overwrite retained SQL or restore over the live database to diagnose a problem.
- Obtain separate authorization for deployment, provider account changes, key rotation, flashing, irreversible changes or deletion. Local authoring does not authorize those actions.

## Stop the public demonstration

The current MQTT connection is deliberately unavailable, and the public dashboard issues no hardware commands. Do not enable a connection or output during an incident.

1. If the rig is operating through some separately configured path, use the accessible physical stop and have its supervisor make it safe.
2. Remove or withdraw the public live-demo content through the admitted admin editor when authorized. This removes presentation; it is not a physical stop.
3. If a future reviewed command publisher is deployed, disable its authoritative command acceptance through that publisher's reviewed procedure. A missing publisher is unavailable, not a successful remote stop.
4. Record the actual maximum remaining output duration and observed safe state. Network loss, a hidden button or a sent MQTT message does not prove that an output stopped.
5. Re-enable only after fresh device safety state, trusted command freshness and the relevant failure tests are reviewed. Never replay an old command queue.

## Disable a payment method

1. Stop initiating the affected method in the reviewed billing policy, using current permissions, the stored version and fresh own-factor proof.
2. Preserve existing agreements, immutable prices, instructions, code reservations and collected/refunded evidence. Do not rewrite an old agreement to match the new policy.
3. Continue the reviewed reconciliation path for already initiated or received transfers. Disabled initiation does not cancel money that has already moved.
4. Resolve ambiguous provider outcomes against the actual selected provider and the owned native ledger. A browser success page is insufficient evidence.
5. Verify that new attempts fail closed and that existing owned records remain readable under their original policy.

Safaricom is selected for Buy Goods. Paystack is now the selected Google Pay gateway after verification against Google's gateway list and Paystack's official Kenya/card-channel documentation. Existing Paystack evidence keeps its provider identity; no historical row or method is renamed. Direct Safaricom API automation and actual merchant enablement remain prerequisites for their respective live paths.

For new Google Pay/card checkout, `PAYSTACK_GOOGLE_PAY_REVIEWED` gates initiation in the isolated backend and `ACCOUNT_CHECKOUT_GOOGLE_PAY_REVIEWED` gates both public presentation and BFF forwarding. Both default off. The public BFF checks its review after exact command/CSRF parsing and before identity verification or forwarding. The backend independently requires exactly the existing `card` channel and checks its gate before any durable checkout attempt. Withdrawing wallet readiness does not block separately configured retained-link reads or transfer verification. Disabling a reviewed billing method remains a separate native policy operation.

Review the actual Kenyan Paystack merchant, KES/Visa/Mastercard eligibility, permitted business category, current processor fees, card-channel enablement and Google Pay activation on Paystack's Developers page. Use the existing `PAYSTACK_CHECKOUT_CHANNELS_JSON` with only the reviewed card channel for new checkout. Public/provider/account/isolation reviews must refer to the same integration. Source flags are not merchant activation or payment evidence; no actual environment file/value was read, edited or enabled here.

Paystack's hosted checkout automatically offers Google Pay on supported browsers/cards, runs it on the card channel and supports `PAN_ONLY` for Kenyan-issued cards. Its own-domain payment-request button offers only `CRYPTOGRAM_3DS`, so the selected source uses the existing hosted checkout and avoids an additional browser SDK/custom card/token flow. Card entry and Google Pay authorization happen in the provider payment screen. The customer explicitly approves each payment; source does not collect Google passwords, PAN/CVV or Google Pay tokens and does not charge automatically.

Sources read on2026-11-13: https://developers.google.com/pay/api/web/reference/request-objects and https://paystack.com/docs/payments/google-pay/. Native immutable amount/KES/reference/recipient, one-attempt claim, signed callback/independent provider verification and separate reviewed period activation remain authoritative. A wallet result, redirect or checkout link is insufficient by itself. Actual wallet/browser/merchant/payment/refund testing remains deferred.

The owner requires no processor subscription. Paystack's official Kenya pricing at https://paystack.com/ke/pricing, read on2026-11-13, states no upfront or monthly fees, zero integration fee and zero maintenance fee. It lists 2.9% per local card transaction and 3.8% per international card transaction; these are transaction charges, not a subscription or a fee-free service. Retain Paystack under that condition, recheck actual merchant terms before activation, and do not silently replace it with a paid plan. Google Pay remains the wallet in the processor's card checkout; it does not provide this application's merchant settlement or verified-payment ledger by itself.

## Credential rotation or revocation

1. Identify the exact isolated consumer and every deployment using the credential. Do not put a replacement credential into the public application or a shared general server environment.
2. Establish the provider's supported rotation/revocation behavior and the outage window before changing it.
3. Provision a separately authorized replacement only to the affected isolated consumer. Keep device, publisher, webhook, delivery and public-read capabilities distinct.
4. Verify a permitted operation and a representative forbidden operation. Verify TLS hostname/CA behavior; never disable certificate checking.
5. Revoke the previous credential and check that it fails. Clear only the affected deployment's retained secret version under the secret-management procedure.
6. Record credential identifiers/versions and outcomes without values. If the result is ambiguous, leave the capability unavailable and reconcile before retrying.

For a device, use one device-specific broker credential. Revoking a lost device must not disclose another device's password or silently grant wildcard access. Firmware signing keys and irreversible hardware security changes require their own reviewed procedure.

## Revoke private staff sessions

1. Use the admitted private session controls for the exact currently authorized session or target. Ordinary active cofounders share operations; protected founder membership rules remain separate.
2. For a stale or lost own handle, use the existing own-session reconciliation flow. A missing, expired or revoked handle cannot be renewed by clearing a cookie.
3. Treat acknowledged native revocation and supported Auth sign-out as separate outcomes. If a dispatched write has an unknown result, reconcile its stored evidence rather than repeating it.
4. Verify denial of the old private session at a protected operation. A hidden screen or removed browser cookie does not prove server-side revocation.
5. Do not delete membership, replace the owner UUID or create a new owner to recover access.

## Staff and permanent-owner recovery

The owner selected **operator-only Supabase recovery** on2026-11-13. This replaces the proposed custom in-app reset workflow. Initial own-TOTP enrollment remains enrollment, not a recovery authority. No public/staff recovery endpoint, recovery role or new privileged key in either app is required by this choice.

1. Open a restricted recovery incident, establish the real person through the organization's independently reviewed identity-proof procedure, and obtain the authorized infrastructure operator's recovery decision. A typed email, support message, public customer login or possession of an old cookie is insufficient. Never invent a reviewer or mark this proof complete from source.
2. Establish the existing Auth UUID from the verified operator record and supported Auth administration. Cross-check the protected membership and, for the permanent owner, the singleton owner registry. Record only approved identifiers/correlation references privately; preserve legitimate customer history. If the UUID or authority cannot be established, stop.
3. Quarantine existing private access before changing Auth credentials. In a separately authorized native operator transaction, use the existing nongranted `app_private.write_staff_identity_revocation(user_id, 'recovery', correlation_id)` and matching sanitized `audit_events` evidence in the same transaction, under the reviewed installed-schema/operator procedure. This fences prior Auth-session issuance, private sessions and step-up grants. It is an infrastructure operation, not a runtime grant or lost-factor bypass. Do not expose this helper to browsers/ordinary runtime roles or disable triggers/constraints. Independently fence any legitimate linked customer access through its existing reviewed revocation boundary; do not delete the customer.
4. Require acknowledged native commit and reconcile the correlation/fence if acknowledgement is lost. An unknown result is not permission to repeat a credential change. Verify an old protected request is denied before proceeding; clearing cookies alone is insufficient.
5. In separately isolated trusted Supabase administration, use supported operations on that same UUID. The installed Auth SDK2.119.0 provides `auth.admin.getUserById(uuid)`, `auth.admin.updateUserById(uuid, allowedCredentialChange)`, `auth.admin.mfa.listFactors({ userId: uuid })` and `auth.admin.mfa.deleteFactor({ userId: uuid, id: exactLostFactorId })`. Select the exact factor from a fresh supported read and verify it belongs to the target; do not blindly delete all factors, create an Auth user, edit privilege metadata, change membership or rerun bootstrap. Privileged Auth administration stays outside both app runtimes; never enter its credential, a password or recovery link into this repository or assistant conversation.
6. For password/email recovery, use the supported operator/provider credential procedure and independently verified new contact. Preserve immutable agreements and original recipient evidence. Do not set a confirmed-email flag merely because an address was typed, silently redirect existing notices, or claim that an operator-issued secret is a user-completed password change.
7. Revoke supported Auth sessions separately. `auth.admin.signOut(validUserAccessToken, 'global')` requires an actual valid user token; a UUID is not that token. An operator acknowledgement invalidates supported refresh sessions but does not by itself prove that previously issued access JWTs stopped working. Do not collect/print another user's token to make this call. If the actual provider session procedure cannot be completed, keep recovery quarantined and record the unresolved outcome.
8. After provider changes/revocation, complete a final separately audited native recovery fence so sessions issued during the recovery window cannot retain access. This is an intentional final quarantine phase, not an automatic retry of an unknown write. Reconcile uncertain outcomes before any further phase.
9. Have the recovered person create a new supported sign-in session after the final fence, enroll/verify their own new TOTP through the existing enrollment flow, and obtain a fresh private AAL2 admission. Verify the unchanged UUID/membership, fresh allowed operation, denial of old handles/tokens/factor, and any separately owned customer access. Enrollment failure does not authorize clearing native fences or restoring an old session.
10. Close the restricted incident only with actual known outcomes, operator/review references and remaining limitations. No recovery drill or credential/session/provider action has been performed by authoring this procedure.

Actual operator custody, identity proof, installed-schema transaction/audit review and supported provider session behavior remain external review/exercise requirements. This document does not supply a runnable privileged reset script or claim a recovery was tested.

## Invitation and member incidents

1. Re-read the exact invitation/member under current authority before changing it.
2. Only the permanent owner manages other cofounder membership/invitations. Active cofounders may manage non-founder staff within the existing rules; restricted staff retain only their exact delegation.
3. Revoke an expired, misaddressed or compromised invitation through its fixed current-version operation. Provider invitation delivery and native staff acceptance are different evidence.
4. Match the intended established Auth identity. Editable Auth metadata, a public customer account or a supplied UUID alone does not grant staff access.
5. Review relevant private sessions and notification authority after deactivation/revocation. Preserve lawful audit and customer records.

For a new intended staff person, use the already published public Login/identity-confirmation flow first. Verify the exact existing confirmed native Auth UUID/email through the supported operator process before authoring the invitation. An existing person keeps their same identity. This does not itself create customer onboarding, membership, staff admission or a second Auth identity; invitation acceptance and own MFA remain separate.

## Backup and restore

1. Record the organization-approved recovery point and recovery time objectives, backup source, encryption/access owner and retained revision. These objectives have not been supplied; do not manufacture them.
2. Restore first to a separately authorized isolated recovery environment. Never overwrite the live service merely to test a backup.
3. Verify the original owner UUID/registry, protected membership, retained obligations, payment-code reservations, immutable evidence, consent and purpose-bound records.
4. Verify schema/permission versions and role isolation against the existing reviewed SQL inventory. Do not rerun the original applied scripts or modify an applied migration.
5. Treat copied credentials and restored sessions as potentially valid access material. Rotate/revoke under the approved recovery procedure before any recovery environment is exposed.
6. Verify application compatibility and forbidden direct access. Record real restore outcomes and unresolved evidence gaps.
7. Obtain operator release authorization before routing production traffic or restoring over live data.

## Hosting rollback

1. Identify the affected public site, private admin site or isolated backend function. Keep their environments and deployment authority independent.
2. Select an existing reviewed deployment revision that is compatible with the current retained schema and contracts.
3. Do not roll back an applied database migration, rewrite immutable financial evidence or publish privileged backend contracts to the public app.
4. Use the hosting provider's supported rollback procedure after authorization.
5. Verify actual protected-operation denial, owned/public reads, no-store headers and the affected functional path. HTTP200 or a login page does not establish overall health.
6. A hosting fallback remains unavailable until its runtime, origin, credential, isolation, TLS and rollback requirements are verified. A written fallback name is not an operational second deployment.

## Retention and rights requests

The owner selected immediate customer service closure while retaining owned data-rights access and sending deletion to staff review. Forward0061 and the existing customer rights flow author this behavior, not yet installed or tested. `CUSTOMER_SERVICE_CLOSURE_REVIEWED` and public `ACCOUNT_CUSTOMER_SERVICE_CLOSURE_REVIEWED` default off and gate the new closure command independently. Native READ COMMITTED/per-customer locking, exact version/request/digest, received deletion request and audit are required for one atomic commit; closure is immutable and no automatic reopening exists.

After a genuine closure, new service writes, consent grants, payment agreements and native checkout-attempt insertions are denied. Owned reads, rights requests, consent withdrawal and separately permitted original financial evidence remain accessible. Staff membership/Auth UUID and original agreements are preserved. A provider checkout already released may still receive money; closure cannot recall a link or execute a refund. Review pending transfers and external processing separately. Retained receipt/reminder choices are not automatically rewritten or claimed withdrawn by this closure. Complete erasure, external requests and legal retention decisions remain separate requirements.

The cofounder overview keeps retained live/test totals and adds active/closed service counts from one native statement. Missing lifecycle data is unavailable. Active means onboarded without a native closure, not a person recently using the app. Actual closure/denial/replay/concurrency/rights/staff separation and native grant tests remain required before enabling the feature; no live customer was closed here.

1. Use the existing owned request and admitted review workflows, with current purpose, version and fresh proof where required.
2. Consult the reviewed data inventory and lawful exceptions before correction, anonymization, disclosure or deletion.
3. Keep captured, reviewed account-only disclosure pages separate from whole-account fulfillment. The current eight-scope page release does not establish that every external processor or backup has been erased.
4. Verify the request owner and exact released snapshot. Do not email arbitrary recipients or publish private review evidence.
5. Track provider/backup/download limitations and actual fulfillment evidence in restricted custody.
6. Do not invent retention periods, legal exceptions or completion notices. Qualified legal decisions remain external inputs.

## Record and review HTTP/certificate health evidence

Source installation order after the existing0061 prerequisites is forward0062 (owned closure disclosure), role0074 → forward0063 → grant0075 (health evidence). These files have not been executed. The existing audit callable stays exactly one; the new isolated machine login may receive only the `stratum_health_probe` capability and its one fixed `health_probe_record(jsonb)` grant. Do not share the writer's database/HMAC credential with staff/public/provider runtimes or use a privileged fallback. Free-host function isolation and actual role/TLS/denial evidence must be established independently.

Writer review names are `HEALTH_INGEST_SQL_REVIEWED`, `HEALTH_INGEST_ISOLATION_REVIEWED`, `HEALTH_INGEST_SIGNATURE_REVIEWED`, `HEALTH_INGEST_TARGETS_REVIEWED` and `HEALTH_INGEST_RETENTION_REVIEWED`. Writer-only names are `HEALTH_INGEST_DATABASE_URL`, `HEALTH_INGEST_DATABASE_CA_PEM`, `HEALTH_INGEST_HMAC_KEY` and the existing `APP_ORIGIN`. No values or environment files were supplied/read/changed. Review switches describe actual prerequisite evidence; setting them does not establish that evidence.

An authorized operator may sample with the existing `--probe` invocation. Optional `node scripts/probe-health.mjs --probe --record` additionally requires `HEALTH_PROBE_RECORDING_REVIEWED` and the separate signature/target reviews, plus the machine HMAC credential in that isolated invocation. It signs only four sanitized samples and posts once to the fixed admin path. Preserve the nonsecret batch/correlation IDs and samples for uncertain-reply reconciliation; never automatically rerun/retry a lost recording or copy a secret into a command/log. A recorded receipt means the native commit was acknowledged, not that every service works.

The admitted audit page explicitly reads the latest received batch. Evidence absent or older than15 minutes is unavailable/stale, and warning/problem samples produce a private attention notice. This is an in-app warning, not delivered email or a configured external monitor. Protected workflows/backend/payments/MQTT/notification delivery/backup restore/abuse control remain unmeasured. Use the existing incident procedure for real failures; do not infer ledger or physical safety from HTTP/TLS results.

Native limits are four distinct public/admin HTTP/TLS checks per batch, ten-minute observation age with a stated30-second clock-skew allowance, 120 new batches/hour and10,000 retained batches. Exact ID/payload recovery is idempotent; conflicting reuse is denied. Define the qualified retention cutoff and evidence custody before activation. Separately authorized operator pruning can remove reviewed old machine samples without disabling update/truncation guards; this continuation pruned nothing. A full store denies new writes, never fabricates healthy or zero values.

## Optional visit collection and private calendar entry

After0063/grants0075, source order is0064 → role0076 →0065 → grant0077. None has run. Keep the analytics policy absent/disabled until purpose/legal basis, current privacy text/digest,1..31-day aggregate retention, bot/test exclusions, ingress/host/signature/TLS/role isolation and actual withdrawal behavior are reviewed. Only separately authorized operator configuration may write the native policy; no customer/staff analytics request grants that capability.

Public review names: `VISITS_PUBLIC_REVIEWED`, `VISITS_PRIVACY_REVIEWED`, `VISITS_INGRESS_REVIEWED`, `VISITS_ABUSE_REVIEWED`, `VISITS_RETENTION_REVIEWED`, `VISITS_NETWORK_INGRESS_REVIEWED`, `VISITS_TEST_EXCLUSION_REVIEWED`. Public BFF transport names: existing `NEXT_PUBLIC_APP_ORIGIN`, `VISITS_BACKEND_ORIGIN`, `VISITS_HMAC_KEY`, `VISITS_PRIVACY_DIGEST`, `VISITS_RATE_LIMIT_REST_URL`, `VISITS_RATE_LIMIT_REST_TOKEN`, `VISITS_TRUSTED_NETWORK_HEADER` and `VISITS_TRAFFIC_CLASS` (only reviewed live traffic is permitted). Writer-only names: existing `APP_ORIGIN`, `VISITS_DATABASE_URL`, `VISITS_DATABASE_CA_PEM`, the shared purpose-specific `VISITS_HMAC_KEY` and `VISITS_PRIVACY_DIGEST`; writer reviews are `VISITS_SQL_REVIEWED`, `VISITS_ISOLATION_REVIEWED`, `VISITS_SIGNATURE_REVIEWED`, `VISITS_PRIVACY_REVIEWED`, `VISITS_RETENTION_REVIEWED`, `VISITS_ABUSE_REVIEWED`. These are names only, not values or activated switches. Never share the writer database credential with the public BFF, health or payment runtime.

An optional observation is one six-field body signed as timestamp + newline + POST + newline + `/v1/visits` + newline + raw body, with canonical32-byte base64url HMAC and60-second timestamp window. The browser sends only after current-notice opt-in; DNT/GPC/private paths/withdrawal prevent further sends. The public BFF uses cookie-name presence only as a spoofable class and a separate hourly rotating network HMAC for five-minute abuse accounting; neither account identity nor raw network enters analytics. No automatic event replay follows a denied/lost receipt. Native capacity denial must remain visible as unavailable, never zero or a fabricated visitor count.

Retention maintenance during admitted collection prunes request-only receipts older than24 hours and coarse days outside the actual reviewed policy. If collection is disabled/inactive, schedule separately authorized operator maintenance to meet the real retention obligation; source does not establish unattended expiry. Individual visit history cannot be exported/erased because none is retained; identify backup/provider/request-log custody separately. Already combined counts cannot be attributed to the withdrawing visitor. Private aggregate chart/stat UI still requires the guide's dataviz skill and completed backend/authorization/measurement tests.

The owner selected one private Google Calendar workspace, with editing and notes in Google and explicit replies to booking inquiries. The admitted `/calendar` entry stays unavailable unless `GOOGLE_CALENDAR_WORKSPACE_REVIEWED` reflects real organization-account/private-sharing/staff-access review. It opens only `https://calendar.google.com/`; Google enforces event/note visibility. Staff check availability and explicitly reply to existing booking inquiries. Embedded editing and synchronization are outside this selected workflow. Source does not establish a confirmed booking or a provisioned provider account.

## Incident escalation and resumption

- Preserve bounded sanitized time, service, category, correlation identifier and known/unknown outcome evidence.
- Contact the organization-approved operator and qualified legal/safety contacts through the privately maintained contact record. No verified emergency contacts have been supplied here.
- Stop the affected capability when its required authorization, safety or delivery state cannot be established.
- Do not turn diagnostic logging into cookie, credential, customer-message, payment-code or private-stack disclosure.
- Record the concrete fix, verification, remaining uncertainty and authorized resumption. A mock alert or source change is not evidence that an external notification was delivered.

## HTTP and certificate sampling

Both applications expose anonymous `GET /api/health` and bodyless `HEAD /api/health`. The exact receipt is `{"state":"responding","check":"http_liveness"}`. It proves that the route answered, without inspecting Auth, the database, customer records, payment providers or hardware. Unsupported methods receive405; query parameters receive400. Responses are not cached and set no cookies.

The admin-owned `scripts/probe-health.mjs` is a one-shot operator tool. The basic `--probe` invocation needs only the existing reviewed `APP_ORIGIN`, `PUBLIC_SITE_URL` and `HEALTH_MONITOR_TARGETS_REVIEWED`; it loads no environment file and accepts no target URL argument. Optional `--probe --record` uses the separate machine credential and recording reviews described above. Neither invocation needs a provider/database credential; do not use a broadly credentialed deployment environment.

The tool samples each fixed `/api/health` and separately validates the origin's TLS certificate, with six-second absolute deadlines, strict bounded JSON, no redirects and no automatic retry. TLS CA and hostname verification remain enabled. A certificate with fourteen days or less remaining produces a warning. Each result contains only the service/check, finite outcome/category/severity, UTC observation, duration in milliseconds, a random correlation ID, retry state and applicable certificate expiry.

Exit0 means these four samples passed; exit1 means a problem, certificate warning or interruption; exit2 means invocation/target configuration is unavailable. Arrange scheduling and alert delivery only through a separately reviewed monitor such as the guide's UptimeRobot option. No monitor account, alert recipient or external delivery is configured by authoring this source.

Treat backend/payment/MQTT/notification/backup/abuse-control status as unavailable until their actual probes and authorized evidence ingestion exist. A liveness sample does not establish protected workflow readiness or a complete service-health system. Hosted proxy/monitor behavior and the probe itself remain unverified until the deferred testing phase.

## Exercise record

Keep completed drill evidence in restricted custody, with: procedure/revision, operator/approval reference, environment, start/end UTC times, expected result, actual observation, pass/fail/not-run, limitations and follow-up owner. No drill is marked passed by creating this file.
