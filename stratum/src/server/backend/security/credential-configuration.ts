import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import { adminReviewComplete } from "../../../lib/admin-runtime-boundary";
import { CredentialDenied } from "./credential-http.js";
import { backendEnvironmentAllowed } from "./runtime-environment.js";

/** Admin-owned credential function contract; no customer/staff review gate substitutes for isolation. */
export type CredentialConfiguration = Readonly<{
  origin: string;
  appOrigin: string;
  ingressKey: string;
  supabaseUrl: string;
  publishableKey: string;
  databaseUrl: string;
  databaseCa: string;
  databaseHostname: string;
  receiptSecret: string;
  redisUrl: string;
  redisToken: string;
  budgetSecret: string;
  budgetNamespace: string;
  fenceSecret: string;
  fenceNamespace: string;
  recoveryReviewed: boolean;
}>;
const gates = [
  "PROCESS_ISOLATION",
  "INGRESS",
  "SQL",
  "SIGNED_IDENTITY",
  "AUTH_SESSION",
  "TLS",
  "BUDGET",
  "SESSION_FENCE",
  "RETENTION",
  "RECEIPT_CAPABILITY",
  "PUBLIC_EXCLUSIONS",
] as const;
/** Parses the admin-owned credential function configuration before Auth/store/database work.
 * @param env Runtime configuration; origins must be distinct HTTPS origins and SQL uses a restricted login.
 * @returns Immutable credential-only configuration; missing review or conflicting authority fails closed.
 * @throws CredentialDenied for missing reviews or malformed configuration. No values are logged.
 * @example credentialConfiguration(process.env)
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function credentialConfiguration(env: NodeJS.ProcessEnv): CredentialConfiguration {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    !gates.every((gate) => adminReviewComplete(env, `CREDENTIAL_${gate}_REVIEWED`)) ||
    !backendEnvironmentAllowed(env, "credential")
  )
    throw new CredentialDenied();
  try {
    const url = (key: string) => new URL(env[`CREDENTIAL_${key}`] ?? "");
    const origin = url("BACKEND_ORIGIN"),
      app = url("APP_ORIGIN"),
      auth = url("SUPABASE_URL");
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
    const database = url("DATABASE_URL"),
      redis = url("REDIS_URL");
    const databaseCa = env.CREDENTIAL_DATABASE_CA_PEM ?? "";
    if (
      database.protocol !== "postgresql:" ||
      !database.username ||
      !database.password ||
      !database.hostname ||
      database.search ||
      database.hash ||
      !/^\/[A-Za-z0-9_-]+$/.test(database.pathname) ||
      !databaseCa.includes("-----BEGIN CERTIFICATE-----") ||
      /^(postgres|stratum_migrator|stratum_admin|stratum_customer|stratum_credentials|stratum_bootstrap|service_role)$/i.test(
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
    const ingressKey = env.CREDENTIAL_INGRESS_KEY ?? "",
      receiptSecret = env.CREDENTIAL_RECEIPT_SECRET ?? "";
    const budgetSecret = env.CREDENTIAL_BUDGET_SECRET ?? "",
      budgetNamespace = env.CREDENTIAL_BUDGET_NAMESPACE ?? "";
    const fenceSecret = env.CREDENTIAL_PUBLIC_FENCE_SECRET ?? "",
      fenceNamespace = env.CREDENTIAL_PUBLIC_FENCE_NAMESPACE ?? "";
    if (
      new Set([ingressKey, receiptSecret, budgetSecret, fenceSecret]).size !== 4 ||
      ![ingressKey, receiptSecret, budgetSecret, fenceSecret].every((value) =>
        /^[A-Za-z0-9_-]{43,128}$/.test(value),
      ) ||
      ![budgetNamespace, fenceNamespace].every((value) => /^[a-z0-9-]{8,40}$/.test(value))
    )
      throw new Error();
    const publishableKey = env.CREDENTIAL_SUPABASE_PUBLISHABLE_KEY ?? "",
      redisToken = env.CREDENTIAL_REDIS_TOKEN ?? "";
    if (
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey) ||
      !/^[A-Za-z0-9_=.-]{40,512}$/.test(redisToken)
    )
      throw new Error();
    return Object.freeze({
      origin: origin.origin,
      appOrigin: app.origin,
      supabaseUrl: auth.origin,
      ingressKey,
      receiptSecret,
      databaseUrl: database.href,
      databaseCa,
      databaseHostname: database.hostname,
      redisUrl: redis.href,
      redisToken,
      budgetSecret,
      budgetNamespace,
      fenceSecret,
      fenceNamespace,
      publishableKey,
      recoveryReviewed: env.CREDENTIAL_RECOVERY_REVIEWED === "true",
    });
  } catch {
    throw new CredentialDenied();
  }
}
