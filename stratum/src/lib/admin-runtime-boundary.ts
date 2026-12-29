import { sharedDatabaseEndpointValid } from "./supabase-database-configuration";

type Environment = Readonly<Record<string, string | undefined>>;

const databases = new Set(
  [
    "AUDIT",
    "BILLING",
    "BILLING_DELIVERY",
    "BILLING_EVIDENCE",
    "CACHE_DELIVERY",
    "CONTENT",
    "CREDENTIAL",
    "CUSTOMER",
    "CUSTOMER_ELIGIBILITY",
    "FAQ",
    "HEALTH_INGEST",
    "INQUIRY_INTAKE",
    "INQUIRY_STAFF",
    "INQUIRY_DELIVERY",
    "INVITATION",
    "INVITATION_ACCEPTANCE",
    "INVITATION_DELIVERY",
    "IOT_ADMIN",
    "IOT_READER",
    "LEGAL",
    "MEDIA",
    "MEMBER",
    "PAYMENT_CUSTOMER",
    "PAYSTACK_CHECKOUT",
    "PAYSTACK_WEBHOOK",
    "PLAN",
    "POLICY",
    "PROFILE",
    "RIGHTS",
    "SETTINGS",
    "STAFF",
    "STAFF_ENROLLMENT",
    "STAFF_LEGAL",
    "STAFF_POLICY",
    "STAFF_RECONCILIATION",
    "SUPPORT",
    "VISITS",
  ].map((prefix) => `${prefix}_DATABASE_URL`),
);
const credentials = new Set([
  "BILLING_BREVO_API_KEY",
  "BILLING_DELIVERY_KEY",
  "BILLING_DELIVERY_RATE_LIMIT_REST_TOKEN",
  "BILLING_EVIDENCE_RATE_LIMIT_REST_TOKEN",
  "BILLING_PROVIDER_CORRELATION_SECRET",
  "BILLING_WEBHOOK_TOKEN",
  "CACHE_DELIVERY_KEY",
  "CACHE_DELIVERY_RATE_LIMIT_REST_TOKEN",
  "CACHE_REVALIDATE_SECRET",
  "CREDENTIAL_BUDGET_SECRET",
  "CREDENTIAL_INGRESS_KEY",
  "CREDENTIAL_PUBLIC_FENCE_SECRET",
  "CREDENTIAL_RECEIPT_SECRET",
  "CREDENTIAL_REDIS_TOKEN",
  "CREDENTIAL_SUPABASE_PUBLISHABLE_KEY",
  "CUSTOMER_BUDGET_SECRET",
  "CUSTOMER_INGRESS_KEY",
  "CUSTOMER_PUBLIC_FENCE_SECRET",
  "CUSTOMER_REDIS_TOKEN",
  "CUSTOMER_SUPABASE_PUBLISHABLE_KEY",
  "HEALTH_INGEST_HMAC_KEY",
  "INQUIRY_BREVO_API_KEY",
  "INQUIRY_BUDGET_SECRET",
  "INQUIRY_DELIVERY_KEY",
  "INQUIRY_INGRESS_KEY",
  "INQUIRY_PROVIDER_CORRELATION_SECRET",
  "INQUIRY_RATE_LIMIT_REST_TOKEN",
  "INQUIRY_WEBHOOK_TOKEN",
  "INVITATION_BREVO_API_KEY",
  "INVITATION_DELIVERY_KEY",
  "INVITATION_ENVELOPE_KEY",
  "INVITATION_PROVIDER_CORRELATION_SECRET",
  "INVITATION_WEBHOOK_TOKEN",
  "IOT_ENVELOPE_KEY",
  "IOT_LIVE_KEY",
  "PAYSTACK_API_SECRET",
  "PAYSTACK_WEBHOOK_RATE_LIMIT_REST_TOKEN",
  "PAYSTACK_WEBHOOK_SIGNING_SECRETS_JSON",
  "STAFF_CSRF_SECRET",
  "STAFF_RATE_LIMIT_REST_TOKEN",
  "SUPABASE_PUBLISHABLE_KEY",
  "VISITS_HMAC_KEY",
]);
const customerSecrets = [
  "BUDGET_SECRET",
  "INGRESS_KEY",
  "PUBLIC_FENCE_SECRET",
  "REDIS_TOKEN",
  "SUPABASE_PUBLISHABLE_KEY",
];
for (const prefix of ["PAYMENT_CUSTOMER", "PAYSTACK_CHECKOUT"]) {
  for (const suffix of customerSecrets) credentials.add(`${prefix}_${suffix}`);
}
const namespaces =
  /^(?:AUDIT|BILLING|CACHE|CONTENT|CREDENTIAL|CUSTOMER|FAQ|HEALTH_INGEST|INQUIRY|INVITATION|IOT|LEGAL|MEDIA|MEMBER|PAYMENT_CUSTOMER|PAYSTACK|PLAN|POLICY|PROFILE|RIGHTS|SETTINGS|STAFF|SUPPORT|VISITS)_/;
const privileged =
  /SERVICE_ROLE|SUPABASE_SECRET|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|MQTT_PUBLISH|CRON_SECRET/i;
const sensitive = /(?:^|_)(?:TOKEN|TOKENS|KEY|KEYS|SECRET|SECRETS|PASSWORD)(?:_|$)|CA_PEM$/i;
const sharedGates = [
  "ADMIN_SHARED_RUNTIME_REVIEWED",
  "ADMIN_DATABASE_TLS_REVIEWED",
  "ADMIN_PUBLIC_BOUNDARY_REVIEWED",
];

function model(environment: Environment): "isolated" | "shared-private" | null {
  const value = environment.ADMIN_RUNTIME_MODEL;
  if (!value || value === "isolated") return "isolated";
  return value === "shared-private" && sharedGates.every((gate) => environment[gate] === "true")
    ? "shared-private"
    : null;
}

/** Check a review without converting a shared backend review into a claim of process isolation.
 * @param environment Server variables; shared mode requires all three independent admin boundary/TLS reviews.
 * @param gate Existing review name; only isolation reviews use the selected runtime boundary instead.
 * @returns False for unknown/unreviewed models or missing reviews. Reads no files and changes no flags.
 */
export function adminReviewComplete(environment: Environment, gate: string): boolean {
  const selected = model(environment);
  if (selected === null) return false;
  if (selected === "shared-private" && gate.endsWith("_ISOLATION_REVIEWED")) return true;
  return environment[gate] === "true";
}

/** Preserve a handler's original credential rejection policy, with an explicit reviewed shared admin alternative.
 * @param environment Actual private server variables; this function never projects or returns credential values.
 * @param name Variable name being checked, including its declared capability namespace.
 * @param value Optional server value, used only for presence and restricted database syntax validation.
 * @param isolatedConflict The handler's original rejection predicate, retained exactly in isolated mode.
 * @returns True when authority conflicts with the selected boundary. Shared mode rejects unlisted names
 * containing token/key/secret/password markers, privileged/deployment/actuation credentials and malformed
 * or privileged database connections. Name checks cannot identify arbitrary credential aliases.
 * @remarks Shared code can access other admin credentials; separate grants and parsed objects are not process isolation.
 * Credential-free shared Supabase endpoint/CA settings are allowed in either model; capability URL checks remain unchanged.
 */
export function adminRuntimeCredentialConflict(
  environment: Environment,
  name: string,
  value: string | undefined,
  isolatedConflict: boolean,
): boolean {
  if (!value) return false;
  const selected = model(environment);
  if (selected === null) return true;
  if (name === "SUPABASE_DATABASE_URL") return !sharedDatabaseEndpointValid(value);
  if (name === "SUPABASE_DATABASE_CA_PEM") return !value.includes("-----BEGIN CERTIFICATE-----");
  if (selected === "isolated") return isolatedConflict;
  // Only this public widget key is exempt from shared credential-name rejection.
  if (name === "STAFF_TURNSTILE_SITE_KEY") return !/^[A-Za-z0-9_-]{20,128}$/.test(value);
  if (privileged.test(name)) return true;
  if (/DATABASE_URL$/i.test(name)) {
    if (!databases.has(name)) return true;
    try {
      const url = new URL(value);
      return (
        url.protocol !== "postgresql:" ||
        !url.hostname ||
        !url.username ||
        !url.password ||
        !!url.search ||
        !!url.hash ||
        !/^\/[A-Za-z0-9_-]+$/.test(url.pathname) ||
        /^(?:postgres|service_role|stratum_admin|stratum_migrator|stratum_bootstrap)$/i.test(
          decodeURIComponent(url.username),
        )
      );
    } catch {
      return true;
    }
  }
  if (name.endsWith("_REVIEWED")) return value !== "true" && value !== "false";
  if (sensitive.test(name))
    return (
      !credentials.has(name) &&
      !(name.endsWith("_DATABASE_CA_PEM") && databases.has(name.replace(/_CA_PEM$/, "_URL")))
    );
  return isolatedConflict && !namespaces.test(name);
}
