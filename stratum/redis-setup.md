# Private Redis operator setup

Updated: 2026-11-16. **75 local Redis/configuration regression tests passed.** The owner has supplied an existing free-plan Upstash endpoint. Its token has not been saved locally, and live connectivity, credential isolation and production activation remain unverified.

## Role alongside Supabase

Supabase Auth remains the identity service; Supabase PostgreSQL remains the durable application database. A separately configured **Upstash Redis HTTPS REST service** supplies short-lived shared staff-attempt counters and consumed OAuth-flow tombstones. Do not create a Redis container inside Supabase, add a Redis SQL migration or expect Supabase setup alone to supply this service. Fixed commands belong to this private application's server-only source; neither application's runtime depends on the local `supabase/` directory.

A tombstone proves only that the application claimed a signed browser flow. It is not an Auth identity, staff membership, MFA proof, admission grant or durable audit record. No database transaction or shared database authority lock may span Redis, Auth or provider/network calls.

## Operator preparation — not performed

1. Obtain separate authorization for the service, infrastructure operators, region/data location, retention, availability, plan and costs. Select or provision an appropriate Upstash Redis service only under that authorization.
2. Isolate production, staging and disposable test databases and credentials. Do not share this private application's credential with the public application, unrelated consumers or previews connected to production. Domain-separated subjects do not make a shared credential safe. The fixed `{stratum-staff-v1}` global counter is not origin-qualified; sharing a Redis database would also share that counter.
3. Review the actual service's HTTPS REST and Lua support and least-privilege credential options. The source sends `EVAL`; its fixed scripts use `INCR`, `EXPIRE` and `SET` with `NX`/`EX`. Verify both script execution and the commands executed within scripts, and whether key restrictions cover exactly the required namespace. A read-only token will not work. If the service cannot enforce the intended command/key scope, stop and review a compensating isolation design; do not silently use an unrestricted shared token.
4. Store real values only in this application's ignored `.env.local` or separately authorized secret-managed hosting environment. Never put them in Markdown, SQL, source, screenshots, browser code or chat. Do not copy another application's environment file. Review logs and traces for redaction before making live requests.
5. Gather the separate evidence below before setting review switches. Configuration validation is not service verification. Missing configuration or a gate other than exact `true` keeps private requests unavailable; do not set gates just to display forms.

## Configuration contract

### Connect your existing Upstash database

1. In Upstash Console, open the Redis database and find its REST API URL and writable REST token. A read-only token cannot run the application's atomic scripts.
2. Put the dashboard's `UPSTASH_REDIS_REST_URL` value under **`STAFF_RATE_LIMIT_REST_URL`** in the ignored `stratum/.env.local` file. The application reads the `STAFF_` name; setting only the dashboard's name has no effect.
3. Put the dashboard's `UPSTASH_REDIS_REST_TOKEN` value under **`STAFF_RATE_LIMIT_REST_TOKEN`** in that same file. Paste it locally; do not send it through chat or commit it.
4. Use a database dedicated to this admin environment. Keep production, staging and test credentials separate, including Netlify deploy previews.
5. When deploying, add those two `STAFF_` variables in the **admin** Netlify site's environment settings. The public `stratum-stem` site does not use this Redis credential.
6. Verify the actual atomic counters, consumed-flow markers, expiry and service isolation before enabling the abuse-control review gate. Supabase CLI login and an Upstash URL alone do not verify this connection.

The private `.env.example` contains public-safe identifiers/defaults and blank operational values/review switches. Leave actual values untouched during local authoring.

| Server-only field             | Required shape/purpose                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `STAFF_RATE_LIMIT_REST_URL`   | The selected HTTPS `.upstash.io` origin; no credentials, query, fragment, explicit port or extra path. Obtain the actual value from the authorized service, not from this guide.                 |
| `STAFF_RATE_LIMIT_REST_TOKEN` | Dedicated REST credential. Parser accepts 20–4096 characters from `A-Za-z0-9_=-`; accepted syntax does not establish permission scope.                                                           |
| `STAFF_CSRF_SECRET`           | Independently generated high-entropy base64url secret, 43–128 characters. Keys CSRF/OAuth binding and domain-separated quota/consumption HMACs. Keep stable across replicas of this environment. |

The remaining foundation fields (`APP_ORIGIN`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `STAFF_DATABASE_URL`, `STAFF_DATABASE_CA_PEM`) and the restricted connection remain required; Redis does not replace them. Never use an owner/migrator/bootstrap/service-role database fallback or disable TLS/RLS.

All eight switches require exact `true` **after separately authorized review and evidence**:

| Switch                                 | Evidence required                                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `STAFF_AUTH_SCHEMA_REVIEWED`           | Actual managed-Auth schema and fixed-operation compatibility.                                                        |
| `STAFF_AUTH_ISSUANCE_REVIEWED`         | Server-maintained original Auth-session issuance, unchanged by refresh.                                              |
| `STAFF_SIGNED_MFA_PROVENANCE_REVIEWED` | Supported same-token signed/live identity and exact verified factor/challenge provenance.                            |
| `STAFF_AUTH_DISPATCH_REVIEWED`         | Server-owned Auth dispatch and restricted operation compatibility.                                                   |
| `STAFF_OAUTH_COMPLETION_REVIEWED`      | Supported Google callback completion, binding consumption and cookie behavior.                                       |
| `STAFF_TLS_ISOLATION_REVIEWED`         | Actual CA/hostname TLS, restricted privileges and credential/process isolation.                                      |
| `STAFF_ABUSE_CONTROLS_REVIEWED`        | Real atomic counters/claims, expiry, namespace/credential isolation, availability and reviewed limits/fairness/cost. |
| `STAFF_AUTH_REVOCATION_REVIEWED`       | Actual supported local/global provider revocation behavior, not just cookie expiry.                                  |

Changing origin, Auth origin or HMAC secret changes consumption keys. An uncoordinated rollout/rotation could let an outstanding flow select another key or split replica behavior. Rotation, restoration, failover and service replacement need a separately reviewed drain/activation procedure; do not flush markers, rotate secrets or switch stores as automatic recovery from a denied callback.

## Fixed transport and operation policies

`src/lib/staff-redis-command.ts` makes one server-side POST with a JSON command array and bearer credential. It uses `cache: "no-store"`, `redirect: "error"`, `AbortSignal.timeout(2500)`, an aggregate **2048-byte** response limit and fatal UTF-8 decoding. The stream reader is cancelled and its lock released in `finally`. Only numeric JSON `result` values **0 or 1**, with no `error` field, are accepted. Missing body/configuration, non-success HTTP, timeout/network failure, invalid UTF-8/JSON, oversized/error/unknown replies fail closed. These source bounds are not measured network deadlines or service guarantees.

| Caller                       | Authored policy                                                                                                                                                                                                                                                                                                      | Denial                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `staff-abuse-control.ts`     | Fixed `EVAL`/`INCR`/`EXPIRE`; global **120 attempts/60 seconds**, password/google/callback/mfa subject **8/300 seconds**, session subject **32/60 seconds**. All keys use `{stratum-staff-v1}`; subjects are domain-separated HMACs. Denials increment counters; one workflow may invoke the limiter more than once. | Numeric `0`: **429**.                                                |
| `staff-oauth-consumption.ts` | Validate signed binding before store work. One fixed `EVAL` performs `SET key consumed NX EX 600`. Key is `{stratum-staff-v1}:oauth-consumed:<64-hex HMAC>` of configured app origin, configured Supabase origin and exact flow ID. Code and binding issuance timestamp cannot choose another same-flow key.         | Numeric `0`: **409**; invalid/expired binding: **403**.              |
| Shared transport             | One attempt, bounded response, generic failure; no diagnostic passthrough.                                                                                                                                                                                                                                           | Unavailable, uncertain/lost, malformed or unknown response: **503**. |

Raw flow IDs, signed bindings, Auth codes and tokens are never Redis keys/values. Tombstones store only `consumed`, retained for **600 seconds from consumption**. Binding validity is also 600 seconds from issuance; future or expired bindings are denied before store work. Freshness is rechecked after acknowledgement and immediately before exchange. Acknowledgement at expiry burns the claim but cannot authorize exchange.

Never delete, release, renew, roll back or repair a claim after success, exchange rejection, missing token, failed identity, lost acknowledgement/reply or cleanup failure. There is no retry or process-memory fallback. An uncertain response may leave a tombstone although that request never exchanged. Expired bindings cannot recreate it. Capacity/eviction/failover that loses an unexpired tombstone can undermine consume-once behavior: review actual retention/durability guarantees rather than treating TTL syntax as proof.

## Callback and recovery boundaries

The callback checks Host, strict parameters and signed binding, rejects an existing private cookie, applies quota and performs stored-Auth-session preflight before awaiting the claim. Only acknowledged, still-fresh claims reach one supported `exchangeCodeForSession(code, { flowId })` call. Gate failure returns the strict generic denial directly: no `auth.finish`, no preflight SDK cookie publication and no Auth/OAuth expiry. Only actual exchange attempts enter the existing returned-token-only, local-only, at-most-once failed-initiation cleanup.

This narrow gate does not serialize password/different-flow identities across tabs, provide success-cookie compare-and-set, handle provider-error callbacks, restore stale cookies or implement same-UUID recovery/deactivation. Do not add an automatic client POST retry or silently abandon an existing identity. Provider code single-use semantics and provider revocation are separate evidence.

## Deferred verification and activation

- **Local source campaign, after authoring:** run each application's own authorized frozen-install/audit, contract/source-boundary, check/build/artifact and browser/accessibility campaign. Current transport, quota, consumption and HTTP definitions are **NOT RUN**. Synthetic streams/abort signals/claim Sets/request-local adapters are not real Upstash, SDK cookie, concurrency, timeout or failover evidence.
- **Separately authorized staging:** launch and interact with the actual private application; initiate a supported Google flow; exercise simultaneous/replayed bound callbacks, lost replies, failures and expiry. Observe exchange authorization and real no-store/host-only cookie propagation without logging callback URLs/codes/tokens. Measure actual Redis atomicity, retention, eviction/failover behavior, isolation, capacity, latency and cost. Review global-counter fairness and denial-of-service exposure; limits are not measured capacity or protection guarantees.
- **Operational readiness:** record nonsecret approvals, service/environment isolation, applied configuration, monitoring/redaction, alerting, restore/rotation/drain procedures and staging evidence. Never disable TLS/RLS, loosen private grants or swap to privileged credentials to bypass a failure. Source completion, service provisioning, verification and production authorization are distinct finish lines.

See [the private operator guide](guide.md) and `../BUILD_PROGRESS.md` for application prerequisites, wider unfinished work and retained historical failures. Local coding does not authorize accounts, provider configuration, Redis provisioning, live SQL, owner bootstrap, cloud changes, costs, deployment, publication or Git commits/pushes.
