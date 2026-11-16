# Private MQTT connections and public project dashboards

The admin **IoT projects** page (`/demonstrations/live`) manages multiple portfolio projects. Each has its own slug, dashboard, broker URL and exact telemetry topic. Visitors use `/demo#live`; they cannot edit a project or see a broker credential. No real device, measurement, broker account or installation is included with the source.

## Project workflow

1. Read the existing catalogue and select a project, or prepare a new draft. Give each project a different slug.
2. Add its actual bucket names, measurement keys, labels, units and bounds. A project may have up to four buckets and twelve widgets. Save through the existing own-authenticator control.
3. Read that saved project's connection settings. Enter the broker's exact secure URL, exact telemetry topic and a dedicated subscribe-only username/password. Save the connection with fresh own TOTP and a real review reference.
4. Configure the device to publish the JSON contract below to that topic. Use separate per-device credentials with publish permission only on its own topic. No project or topic is compiled into the application.
5. Select **Verify fresh device upload**. Verification connects to the broker and requires an actual, complete, correctly typed observation less than30 seconds old. Supplying a review reference alone cannot verify a project.
6. Approve and publish the project through the existing content workflow. Visitors receive readings only while that exact dashboard layout is verified and currently published. Drafts are never used for public acquisition.

Changing the broker credentials/topic or replacing the connection disables verification and clears its retained sample. A changed dashboard must be verified against its new exact layout. **Disable public readings** stops new acquisition for that project. Withdrawing its content publication also blocks acquisition. Already rendered readings expire at the30-second observation boundary; public reads run at most once every15 seconds after the preceding request completes.

## URLs and device messages

Use the broker's advertised secure endpoint. The supported forms are `mqtts://HOST:8883` and `wss://HOST:8884/mqtt` (also WSS443). Do not substitute an HTTPS console URL or assume a port proves TLS. Normal certificate/hostname verification stays enabled. Plain MQTT, plain WebSocket, URL credentials, redirects, wildcard topics, local addresses and private networks are rejected. This version requires a public IPv4 DNS answer.

The following is a **schema example, not a measured reading**. Replace its names with the project's configured bucket/metric keys and supply the actual UTC observation time, sequence and measurements:

```json
{
  "observedAt": "2026-11-14T12:00:00Z",
  "sequence": 1,
  "values": {
    "your_bucket": {
      "your_numeric_metric": 21.5,
      "your_status_metric": true
    }
  }
}
```

Every configured widget needs a matching value. Only configured bucket/metric names and numbers/booleans are accepted; there are no text, location, contact or credential fields. Numeric values are bounded to±1,000,000,000 and gauges additionally enforce their configured range. Sequence is a nonnegative safe integer that must increase, and observation time must also increase. Persist the sequence across device restarts or use a monotonic device timestamp counter; reconnecting does not make an old retained sample fresh. UTF-8 payloads are limited to8KiB.

The backend subscribes on demand for at most eight seconds and closes the connection afterward. Publishing a retained latest observation is useful, but its original timestamp still controls freshness. Publish often enough for the reviewed freshness window. This implementation stores the latest accepted sample only; it is not a continuous history archive. No server or worker must stay running between requests, and no hardware-control/publish endpoint is provided.

## Installation and isolation

The source installation order is existing0065/grant0077 → `permissions/0078_iot_roles.sql` → `migrations/0066_private_project_iot.sql` → `permissions/0079_iot_operations.sql`. All146 production SQL files, including these files, installed in the approved disposable PostgreSQL16.16 campaign; customer/platform installation assertions and48 staff transaction cases passed with owned cleanup. This proves the local installation and exercised assertions, not every acquisition/publication race or managed Supabase compatibility. See `SUPABASE_REMAINING_INSTALLATION.md` for the138-file order still unconfirmed installed in Supabase.0066 deliberately stops if the installed0060 single-project validator does not match its expected restriction.

Provision separate restricted logins for `stratum_iot_admin` and `stratum_iot_reader`, following the established role/TLS setup. Neither gets table, helper, Auth administration or generic SQL access. Admin changes use native portfolio permissions, fresh own TOTP, expected versions, replay evidence, audit and a final deferred commit check. Acquisition uses native per-project leases and current verified-publication checks before returning data.

Supply values privately through the reviewed isolated runtime mechanism; these are **variable names only**:

| Runtime | Additional configuration names |
| --- | --- |
| Admin management `/api/iot` | `IOT_ADMIN_DATABASE_URL`, `IOT_ADMIN_DATABASE_CA_PEM`, `IOT_ENVELOPE_KEY`, `IOT_LIVE_KEY` |
| Admin acquisition `/v1/iot-live` | `IOT_READER_DATABASE_URL`, `IOT_READER_DATABASE_CA_PEM`, `IOT_ENVELOPE_KEY`, `IOT_LIVE_KEY` |
| Public reader `/api/iot/{slug}` | `IOT_BACKEND_ORIGIN`, `IOT_LIVE_KEY`, `IOT_RATE_LIMIT_REST_URL`, `IOT_RATE_LIMIT_REST_TOKEN` |

The two admin capabilities use the existing reviewed staff/foundation parser, including its origin, publishable Auth, CSRF and abuse prerequisites. The default isolated model still rejects competing credentials and requires `IOT_PROCESS_ISOLATION_REVIEWED`. The approved shared admin model below uses different boundary reviews; it does not turn that isolation flag on. `IOT_SQL_REVIEWED` and `IOT_BROKER_ACL_REVIEWED` remain independent requirements. Public reads additionally require `IOT_PUBLIC_READ_REVIEWED`, `IOT_PUBLIC_ABUSE_REVIEWED` and `IOT_PUBLIC_SQL_REVIEWED`, the existing public origin, and a verified hosting guarantee for `x-nf-client-connection-ip`. Without the SQL review, the public catalogue omits dashboard definitions rather than trusting an older native installation. Do not trust a caller-supplied forwarded-IP header on an unreviewed host.

`IOT_ENVELOPE_KEY` and `IOT_LIVE_KEY` are different random32-byte canonical base64url values. The envelope key is admin-only. AES-256-GCM binds ciphertext to the project UUID and original credential version. Rotating the encryption key requires reviewed re-encryption or re-entry of each private connection; do not discard the old key before handling existing ciphertext. Rotating the signing key requires coordinated public/admin configuration. Never place either key or a broker password in published content.

Separate routes in one Next.js process do **not** establish secret isolation. Isolated deployments retain the original credential rejection rules. The owner-approved alternative treats the admin application as one trusted private backend and deploys the public application separately. No new host or paid plan is selected.

The shared alternative is now implemented in `stratum/src/lib/admin-runtime-boundary.ts` and the admin capability parsers, including payment/customer projections. Select `ADMIN_RUNTIME_MODEL` as `shared-private` only in the private admin runtime. It requires genuine `ADMIN_SHARED_RUNTIME_REVIEWED`, `ADMIN_DATABASE_TLS_REVIEWED` and `ADMIN_PUBLIC_BOUNDARY_REVIEWED` reviews. All are absent/off until actual hosting, narrow logins/TLS, preview/build secret scope and public responses/artifacts are reviewed. Existing SQL, signed identity, MFA, CSRF, abuse, privacy and provider reviews remain independent. Blank/`isolated` retains the legacy model; an unknown or unreviewed model denies availability.

Shared mode checks declared database/credential names and rejects unlisted names containing token/key/secret/password markers, privileged database users, broad Auth keys, deployment hooks and MQTT actuation credentials. Name filters cannot identify arbitrary credential aliases; actual runtime inventory review remains necessary. Each parser returns only its own configuration. Purpose-specific native grants, fresh staff TOTP, signed public requests, encryption and publication filtering remain unchanged. A compromise that executes code in one admin handler could access other admin-held credentials; parsed objects and grants do not remove that shared-process risk. This explicitly replaces per-handler isolation for the approved shared deployment, rather than claiming routes establish isolation. No environment value, review flag, provider account or deployed runtime was changed.

Native acquisition is limited to60 new connections/minute globally and one15-second lease per project. Public requests also use separate global/network budgets (120 and20/minute). These are application bounds, not proof of a HiveMQ Free allowance. Review actual broker plan limits, disconnect/reconnect behavior, retained delivery, MQTT5 support, exact subscription ACLs and denied publish/wildcard/private-topic access before activation.

## Verification limits

Focused synthetic tests cover endpoint/SSRF rules, authenticated encryption binding, exact sample validation, SUBACK denial, DNS pinning, abort handling and socket cleanup. Public catalogue tests cover multiple project slugs, withholding dashboard definitions before native review, ordinary case-study preservation and failed reads. They do not prove an actual HiveMQ account, native database installation, provider ACLs, hosting isolation or physical measurements. A real setup must additionally exercise two separate projects, cross-project denial, replacement/disable/withdrawal races, missing/mismatched/expired acquisition claims, stale and duplicate messages, lost replies and failed COMMITs before marking operational readiness. A missing claim or native lease must never authorize writing a reading;0066 explicitly rejects these states before accepting a sample.
