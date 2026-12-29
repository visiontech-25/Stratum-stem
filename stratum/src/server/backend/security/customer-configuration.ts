import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import { adminReviewComplete } from "../../../lib/admin-runtime-boundary";
import { CustomerDenied } from "./http.js";
import { backendEnvironmentAllowed } from "./runtime-environment.js";

export type CustomerConfiguration = Readonly<{
  origin: string;
  appOrigin: string;
  ingressKey: string;
  supabaseUrl: string;
  publishableKey: string;
  databaseUrl: string;
  databaseCa: string;
  databaseHostname: string;
  historyReviewed: boolean;
  supportReviewed: boolean;
  rightsHistoryReviewed: boolean;
  rightsDeliveryReviewed: boolean;
  /** New closure command availability only; native closed-state enforcement remains independent. */
  serviceClosureReviewed?: boolean;
  redisUrl: string;
  redisToken: string;
  budgetSecret: string;
  budgetNamespace: string;
  fenceSecret: string;
  fenceNamespace: string;
}>;
const gates = [
  "CUSTOMER_PROCESS_ISOLATION_REVIEWED",
  "CUSTOMER_INGRESS_REVIEWED",
  "CUSTOMER_SQL_REVIEWED",
  "CUSTOMER_SIGNED_IDENTITY_REVIEWED",
  "CUSTOMER_AUTH_SESSION_REVIEWED",
  "CUSTOMER_TLS_REVIEWED",
  "CUSTOMER_BUDGET_REVIEWED",
  "CUSTOMER_SESSION_FENCE_REVIEWED",
  "CUSTOMER_LEGAL_SAFEGUARDING_REVIEWED",
  "CUSTOMER_RETENTION_REVIEWED",
  "RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED",
] as const;
/** Parses the admin-owned customer function configuration before Auth/store/database work.
 * @param env Runtime configuration; origins must be distinct HTTPS origins and SQL uses a restricted login.
 * @returns Immutable customer-only configuration. Missing review or conflicting credentials fail closed; rights delivery additionally requires contact/payment SQL and privacy/procedure reviews, without enabling mail.
 * @throws CustomerDenied when configuration or independent isolation review is unavailable.
 * @example customerConfiguration(process.env)
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function customerConfiguration(env: NodeJS.ProcessEnv): CustomerConfiguration {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    !gates.every((gate) => adminReviewComplete(env, gate)) ||
    !backendEnvironmentAllowed(env, "customer")
  )
    throw new CustomerDenied();
  try {
    const url = (key: string): URL => new URL(env[key] ?? "");
    const origin = url("CUSTOMER_BACKEND_ORIGIN"),
      app = url("CUSTOMER_APP_ORIGIN"),
      auth = url("CUSTOMER_SUPABASE_URL");
    for (const value of [origin, app, auth])
      if (
        value.protocol !== "https:" ||
        value.username ||
        value.password ||
        value.pathname !== "/" ||
        value.search ||
        value.hash
      )
        throw new Error();
    if (
      origin.origin !== env.APP_ORIGIN ||
      new Set([origin.origin, app.origin, auth.origin]).size !== 3
    )
      throw new Error();
    const database = url("CUSTOMER_DATABASE_URL"),
      redis = url("CUSTOMER_REDIS_URL");
    const databaseCa = env.CUSTOMER_DATABASE_CA_PEM ?? "";
    if (
      database.protocol !== "postgresql:" ||
      !database.username ||
      !database.password ||
      !database.hostname ||
      database.search ||
      database.hash ||
      !/^\/[A-Za-z0-9_-]+$/.test(database.pathname) ||
      !databaseCa.includes("-----BEGIN CERTIFICATE-----") ||
      /^(postgres|stratum_migrator|stratum_admin|stratum_bootstrap|service_role)$/i.test(
        decodeURIComponent(database.username),
      )
    )
      throw new Error();
    if (
      redis.protocol !== "https:" ||
      !/^[a-z0-9-]+\.upstash\.io$/.test(redis.hostname) ||
      redis.port ||
      redis.username ||
      redis.password ||
      redis.pathname !== "/" ||
      redis.search ||
      redis.hash
    )
      throw new Error();
    const ingressKey = env.CUSTOMER_INGRESS_KEY ?? "",
      budgetSecret = env.CUSTOMER_BUDGET_SECRET ?? "";
    const budgetNamespace = env.CUSTOMER_BUDGET_NAMESPACE ?? "";
    // Must match the public application's reviewed durable session-fence configuration.
    const fenceSecret = env.CUSTOMER_PUBLIC_FENCE_SECRET ?? "",
      fenceNamespace = env.CUSTOMER_PUBLIC_FENCE_NAMESPACE ?? "";
    const publishableKey = env.CUSTOMER_SUPABASE_PUBLISHABLE_KEY ?? "",
      redisToken = env.CUSTOMER_REDIS_TOKEN ?? "";
    if (
      !/^[A-Za-z0-9_-]{43,128}$/.test(ingressKey) ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(budgetSecret) ||
      !/^[a-z0-9-]{8,40}$/.test(budgetNamespace) ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(fenceSecret) ||
      !/^[a-z0-9-]{8,40}$/.test(fenceNamespace) ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey) ||
      !/^[A-Za-z0-9_=.-]{40,512}$/.test(redisToken)
    )
      throw new Error();
    return Object.freeze({
      origin: origin.origin,
      appOrigin: app.origin,
      ingressKey,
      supabaseUrl: auth.origin,
      publishableKey,
      databaseUrl: database.href,
      databaseCa,
      databaseHostname: database.hostname,
      historyReviewed: env.CUSTOMER_HISTORY_REVIEWED === "true",
      supportReviewed: env.CUSTOMER_SUPPORT_THREAD_REVIEWED === "true",
      serviceClosureReviewed: env.CUSTOMER_SERVICE_CLOSURE_REVIEWED === "true",
      rightsHistoryReviewed: env.CUSTOMER_RIGHTS_HISTORY_REVIEWED === "true",
      // Old account-release approval alone must not widen delivery to newly retained contact/payment snapshots.
      rightsDeliveryReviewed:
        env.RIGHTS_ACCOUNT_RELEASE_SQL_REVIEWED === "true" &&
        env.CUSTOMER_RIGHTS_DELIVERY_REVIEWED === "true" &&
        env.RIGHTS_CONTACT_PAYMENT_SQL_REVIEWED === "true" &&
        env.RIGHTS_CONTACT_PAYMENT_REVIEWED === "true",
      redisUrl: redis.href,
      redisToken,
      budgetSecret,
      budgetNamespace,
      fenceSecret,
      fenceNamespace,
    });
  } catch {
    throw new CustomerDenied();
  }
}
