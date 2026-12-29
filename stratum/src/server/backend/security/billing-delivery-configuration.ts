import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { z } from "zod";
import { brevoApiKey } from "./brevo-evidence";
/** Dedicated one-shot billing sender configuration; no staff, customer mutation, Paystack or other database capability. */
export type BillingDeliveryConfiguration = Readonly<{
  appOrigin: string;
  publicOrigin: string;
  databaseUrl: string;
  databaseCa: string;
  databaseHostname: string;
  dispatchKey: string;
  sender: string;
  apiKey: string;
  correlationKey: string;
  dailyLimit: number;
  budgetUrl: string;
  budgetToken: string;
  remindersReviewed: boolean;
}>;
/** Parses genuine sender/domain/receipt preferences and Free-budget prerequisites before network work.
 * Reminder availability additionally needs independent SQL, seven-day privacy/window, schedule and platform-invocation reviews;
 * their absence disables only reminders. None of these reviews supplies customer consent or recipient authority.
 * @param env Actual server environment, not browser flags.
 * @returns Narrow validated configuration or null. No defaults, provider setup, sending or isolation claims.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function billingDeliveryConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): BillingDeliveryConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "BILLING_DELIVERY_SQL_REVIEWED",
      "BILLING_DELIVERY_PROCESS_ISOLATION_REVIEWED",
      "BILLING_DELIVERY_DISPATCH_REVIEWED",
      "BILLING_EMAIL_REVIEWED",
      "BILLING_SENDER_DOMAIN_REVIEWED",
      "BILLING_SENDER_ALIGNMENT_REVIEWED",
      "BILLING_FREE_EMAIL_REVIEWED",
      "BILLING_DELIVERY_BUDGET_REVIEWED",
      "BILLING_RECEIPT_PREFERENCES_REVIEWED",
      "BILLING_BREVO_CONTRACT_REVIEWED",
      "BILLING_DELIVERY_EVIDENCE_SQL_REVIEWED",
      "BILLING_PROVIDER_CORRELATION_REVIEWED",
    ].some((key) => !adminReviewComplete(env, key))
  )
    return null;
  if (
    Object.entries(env).some(([key, value]) =>
      adminRuntimeCredentialConflict(
        env,
        key,
        value,
        Boolean(
          value &&
          ((key.endsWith("DATABASE_URL") && key !== "BILLING_DELIVERY_DATABASE_URL") ||
            /SERVICE_ROLE|SUPABASE_SECRET|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|MQTT_PUBLISH/i.test(
              key,
            ) ||
            (/BREVO/i.test(key) &&
              key !== "BILLING_BREVO_API_KEY" &&
              key !== "BILLING_BREVO_CONTRACT_REVIEWED") ||
            /^(?:BILLING_EVIDENCE_|BILLING_WEBHOOK_)/.test(key)),
        ),
      ),
    )
  )
    return null;
  try {
    const databaseUrl = env.BILLING_DELIVERY_DATABASE_URL ?? "",
      databaseCa = env.BILLING_DELIVERY_DATABASE_CA_PEM ?? "",
      database = new URL(databaseUrl);
    if (
      database.protocol !== "postgresql:" ||
      !database.hostname ||
      !database.username ||
      !database.password ||
      database.search ||
      database.hash ||
      !/^\/[A-Za-z0-9_-]+$/.test(database.pathname) ||
      ["postgres", "service_role", "stratum_migrator", "stratum_bootstrap"].includes(
        decodeURIComponent(database.username),
      ) ||
      !databaseCa.includes("-----BEGIN CERTIFICATE-----")
    )
      return null;
    const origin = z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value);
        return (
          url.origin === value &&
          url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          !url.port &&
          url.hostname.includes(".")
        );
      });
    const appOrigin = origin.parse(env.APP_ORIGIN),
      publicOrigin = origin.parse(env.BILLING_PUBLIC_ORIGIN);
    if (appOrigin === publicOrigin) return null;
    const dispatchKey = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(env.BILLING_DELIVERY_KEY);
    const sender = z
      .string()
      .email()
      .max(254)
      .regex(/^[\x21-\x7e]+$/)
      .parse(env.BILLING_SENDER_EMAIL);
    if (sender !== env.BILLING_ORGANISATION_CONTACT_EMAIL) return null;
    const apiKey = brevoApiKey.parse(env.BILLING_BREVO_API_KEY);
    const correlationKey = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(env.BILLING_PROVIDER_CORRELATION_SECRET);
    if (correlationKey === dispatchKey || correlationKey === apiKey) return null;
    // An explicitly reviewed local invocation allocation is not the provider's shared Auth/application quota.
    const dailyLimit = Number(
      z
        .string()
        .regex(/^[1-9][0-9]{0,5}$/)
        .parse(env.BILLING_DELIVERY_DAILY_LIMIT),
    );
    if (!Number.isSafeInteger(dailyLimit) || dailyLimit > 100000) return null;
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
      .parse(env.BILLING_DELIVERY_RATE_LIMIT_REST_URL);
    const budgetToken = z
      .string()
      .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
      .parse(env.BILLING_DELIVERY_RATE_LIMIT_REST_TOKEN);
    return {
      appOrigin,
      publicOrigin,
      databaseUrl,
      databaseCa,
      databaseHostname: database.hostname,
      dispatchKey,
      sender,
      apiKey,
      correlationKey,
      dailyLimit,
      budgetUrl,
      budgetToken,
      remindersReviewed: [
        "BILLING_REMINDERS_SQL_REVIEWED",
        "BILLING_REMINDERS_PRIVACY_REVIEWED",
        "BILLING_REMINDERS_PLATFORM_REVIEWED",
        "BILLING_REMINDERS_SCHEDULE_REVIEWED",
      ].every((key) => adminReviewComplete(env, key)),
    };
  } catch {
    return null;
  }
}
