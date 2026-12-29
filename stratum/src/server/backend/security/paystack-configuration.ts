import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { z } from "zod";
import { customerConfiguration, type CustomerConfiguration } from "./customer-configuration";
import type { PaystackSignatureConfiguration } from "./paystack-signature";

const origin = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.origin === value &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.hostname.includes(".")
    );
  });
const secret = z.string().regex(/^sk_(?:live|test)_[A-Za-z0-9]{20,200}$/);
/** Isolated owned checkout capability; googlePayReviewed gates new card/wallet initialization only.
 * Retained link/transfer recovery keeps its original native channel facts when wallet setup is unavailable.
 */
export type PaystackCheckoutConfiguration = CustomerConfiguration &
  Readonly<{
    apiSecret: string;
    domain: "live" | "test";
    channels: ("card" | "mobile_money")[];
    googlePayReviewed: boolean;
  }>;
/** Webhook-only SQL/provider verification configuration; no customer token, staff session or checkout permission. */
export type PaystackWebhookConfiguration = Readonly<{
  appOrigin: string;
  databaseUrl: string;
  databaseCa: string;
  databaseHostname: string;
  apiSecret: string;
  domain: "live" | "test";
  signature: PaystackSignatureConfiguration;
  budgetUrl: string;
  budgetToken: string;
}>;
function isolated(env: Readonly<Record<string, string | undefined>>, databaseKey: string): boolean {
  return !Object.entries(env).some(([key, value]) =>
    adminRuntimeCredentialConflict(
      env,
      key,
      value,
      Boolean(
        value &&
        ((key.endsWith("DATABASE_URL") && key !== databaseKey) ||
          /SERVICE_ROLE|SUPABASE_SECRET|DEPLOY_TOKEN|BUILD_HOOK|RESEND|BREVO|SMTP|MQTT_PUBLISH|CRON_SECRET/i.test(
            key,
          ) ||
          /^(?:CUSTOMER_|CREDENTIAL_|PAYMENT_CUSTOMER_|BILLING_)/.test(key) ||
          (/SECRET_KEYS?/i.test(key) && key !== "PAYSTACK_API_SECRET")),
      ),
    ),
  );
}
function account(env: Readonly<Record<string, string | undefined>>) {
  const apiSecret = secret.parse(env.PAYSTACK_API_SECRET),
    domain = z.enum(["live", "test"]).parse(env.PAYSTACK_DOMAIN);
  if (
    !apiSecret.startsWith(`sk_${domain}_`) ||
    env.PAYSTACK_ACCOUNT_METHODS_REVIEWED !== "true" ||
    env.PAYSTACK_FREE_OPERATIONS_REVIEWED !== "true" ||
    env.PAYSTACK_PROVIDER_CONTRACT_REVIEWED !== "true"
  )
    throw new Error("Provider prerequisites unavailable.");
  return { apiSecret, domain };
}
/** Parses disabled-by-default checkout prerequisites using the existing customer Auth/TLS/budget/fence parser.
 * @param env Actual isolated function environment. Projection never establishes hosting isolation.
 * @returns Narrow configuration or null; no default account, supported method, review or credential.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function paystackCheckoutConfiguration(
  env: NodeJS.ProcessEnv,
): PaystackCheckoutConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    !isolated(env, "PAYSTACK_CHECKOUT_DATABASE_URL") ||
    env.PAYSTACK_CHECKOUT_SQL_REVIEWED !== "true" ||
    !adminReviewComplete(env, "PAYSTACK_CHECKOUT_PROCESS_ISOLATION_REVIEWED") ||
    env.PAYSTACK_CHECKOUT_AGREEMENT_REVIEWED !== "true" ||
    env.PAYSTACK_CHECKOUT_RECOVERY_REVIEWED !== "true" ||
    env.PAYSTACK_CHECKOUT_NATIVE_POLICY_SQL_REVIEWED !== "true"
  )
    return null;
  try {
    const provider = account(env),
      projected: NodeJS.ProcessEnv = {
        NODE_ENV: env.NODE_ENV,
        APP_ORIGIN: env.APP_ORIGIN,
        ADMIN_RUNTIME_MODEL: env.ADMIN_RUNTIME_MODEL,
        ADMIN_SHARED_RUNTIME_REVIEWED: env.ADMIN_SHARED_RUNTIME_REVIEWED,
        ADMIN_DATABASE_TLS_REVIEWED: env.ADMIN_DATABASE_TLS_REVIEWED,
        ADMIN_PUBLIC_BOUNDARY_REVIEWED: env.ADMIN_PUBLIC_BOUNDARY_REVIEWED,
        RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED: env.RIGHTS_SUPPORT_REDACTION_SQL_REVIEWED,
      };
    for (const [key, value] of Object.entries(env))
      if (key.startsWith("PAYSTACK_CHECKOUT_"))
        projected[key.replace(/^PAYSTACK_CHECKOUT_/, "CUSTOMER_")] = value;
    const customer = customerConfiguration(projected);
    const channels = z
      .array(z.enum(["card", "mobile_money"]))
      .min(1)
      .max(2)
      .refine((values) => new Set(values).size === values.length)
      .parse(JSON.parse(env.PAYSTACK_CHECKOUT_CHANNELS_JSON ?? ""));
    if (
      Object.entries(env).some(([key, value]) =>
        adminRuntimeCredentialConflict(
          env,
          key,
          value,
          Boolean(value && /^PAYSTACK_WEBHOOK_/.test(key)),
        ),
      )
    )
      return null;
    return Object.freeze({
      ...customer,
      ...provider,
      channels,
      googlePayReviewed: env.PAYSTACK_GOOGLE_PAY_REVIEWED === "true",
    });
  } catch {
    return null;
  }
}
/** Parses explicit modern or legacy webhook mode, independent TLS and bounded Free dispatch prerequisites.
 * @param env Actual webhook-only runtime environment; modern verification never falls back.
 * @returns Configuration or null before provider/store work. Keys are never returned to a browser.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function paystackWebhookConfiguration(
  env: NodeJS.ProcessEnv,
): PaystackWebhookConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    !isolated(env, "PAYSTACK_WEBHOOK_DATABASE_URL") ||
    [
      "PAYSTACK_WEBHOOK_SQL_REVIEWED",
      "PAYSTACK_WEBHOOK_PROCESS_ISOLATION_REVIEWED",
      "PAYSTACK_WEBHOOK_SIGNATURE_REVIEWED",
      "PAYSTACK_WEBHOOK_EVENT_CONTRACT_REVIEWED",
      "PAYSTACK_WEBHOOK_BUDGET_REVIEWED",
    ].some((key) => !adminReviewComplete(env, key)) ||
    Object.entries(env).some(([key, value]) =>
      adminRuntimeCredentialConflict(
        env,
        key,
        value,
        Boolean(value && /^PAYSTACK_CHECKOUT_/.test(key)),
      ),
    )
  )
    return null;
  try {
    const provider = account(env),
      appOrigin = origin.parse(env.APP_ORIGIN);
    const databaseUrl = env.PAYSTACK_WEBHOOK_DATABASE_URL ?? "",
      database = new URL(databaseUrl),
      databaseCa = env.PAYSTACK_WEBHOOK_DATABASE_CA_PEM ?? "";
    if (
      database.protocol !== "postgresql:" ||
      !database.username ||
      !database.password ||
      !database.hostname ||
      database.search ||
      database.hash ||
      !/^\/[A-Za-z0-9_-]+$/.test(database.pathname) ||
      /^(postgres|service_role|stratum_migrator|stratum_bootstrap)$/i.test(
        decodeURIComponent(database.username),
      ) ||
      !databaseCa.includes("-----BEGIN CERTIFICATE-----")
    )
      return null;
    const mode = z.enum(["modern", "legacy"]).parse(env.PAYSTACK_WEBHOOK_SIGNATURE_MODE);
    const signature: PaystackSignatureConfiguration =
      mode === "modern"
        ? {
            mode,
            secrets: z
              .array(z.string().regex(/^whsec_[A-Za-z0-9_-]{20,200}$/))
              .min(1)
              .max(2)
              .refine((values) => new Set(values).size === values.length)
              .parse(JSON.parse(env.PAYSTACK_WEBHOOK_SIGNING_SECRETS_JSON ?? "")),
          }
        : { mode, apiSecret: provider.apiSecret };
    const budgetUrl = z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value);
        return (
          url.protocol === "https:" &&
          /^[a-z0-9-]+\.upstash\.io$/.test(url.hostname) &&
          !url.port &&
          !url.username &&
          !url.password &&
          url.pathname === "/" &&
          !url.search &&
          !url.hash
        );
      })
      .parse(env.PAYSTACK_WEBHOOK_RATE_LIMIT_REST_URL);
    const budgetToken = z
      .string()
      .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
      .parse(env.PAYSTACK_WEBHOOK_RATE_LIMIT_REST_TOKEN);
    return {
      ...provider,
      appOrigin,
      databaseUrl,
      databaseCa,
      databaseHostname: database.hostname,
      signature,
      budgetUrl,
      budgetToken,
    };
  } catch {
    return null;
  }
}
