import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { z } from "zod";
import { brevoWebhookToken } from "./brevo-evidence";

/** Evidence-only billing capability; no provider API, dispatch, staff Auth or mail-claim credential. */
export type BillingEvidenceConfiguration = Readonly<{
  appOrigin: string;
  databaseUrl: string;
  databaseCa: string;
  databaseHostname: string;
  webhookToken: string;
  correlationKey: string;
  budgetUrl: string;
  budgetToken: string;
  remindersReviewed: boolean;
}>;
/** Parses reviewed Brevo callback/TLS/Free-budget prerequisites without reading a credential file or enabling gates.
 * Separate reminder SQL/correlation reviews default off and do not widen the retained receipt callback.
 * @param env Actual isolated server environment, not browser-supplied flags.
 * @returns Narrow configuration or null on absent reviews, malformed values or conflicting capability secrets.
 * @remarks Header bearer authentication is not raw-body HMAC; preserving the original custom correlation requires review.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function billingEvidenceConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): BillingEvidenceConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "BILLING_EVIDENCE_SQL_REVIEWED",
      "BILLING_EVIDENCE_PROCESS_ISOLATION_REVIEWED",
      "BILLING_EVIDENCE_BREVO_CONTRACT_REVIEWED",
      "BILLING_EVIDENCE_WEBHOOK_REVIEWED",
      "BILLING_EVIDENCE_CORRELATION_REVIEWED",
      "BILLING_EVIDENCE_BUDGET_REVIEWED",
    ].some((key) => !adminReviewComplete(env, key))
  )
    return null;
  const allowedBilling = new Set([
    "BILLING_EVIDENCE_DATABASE_URL",
    "BILLING_EVIDENCE_DATABASE_CA_PEM",
    "BILLING_WEBHOOK_TOKEN",
    "BILLING_PROVIDER_CORRELATION_SECRET",
    "BILLING_EVIDENCE_RATE_LIMIT_REST_URL",
    "BILLING_EVIDENCE_RATE_LIMIT_REST_TOKEN",
    "BILLING_EVIDENCE_SQL_REVIEWED",
    "BILLING_EVIDENCE_PROCESS_ISOLATION_REVIEWED",
    "BILLING_EVIDENCE_BREVO_CONTRACT_REVIEWED",
    "BILLING_EVIDENCE_WEBHOOK_REVIEWED",
    "BILLING_EVIDENCE_CORRELATION_REVIEWED",
    "BILLING_EVIDENCE_BUDGET_REVIEWED",
    "BILLING_EVIDENCE_REMINDERS_SQL_REVIEWED",
    "BILLING_EVIDENCE_REMINDERS_CORRELATION_REVIEWED",
  ]);
  if (
    Object.entries(env).some(([key, value]) =>
      adminRuntimeCredentialConflict(
        env,
        key,
        value,
        Boolean(
          value &&
          ((key.endsWith("DATABASE_URL") && key !== "BILLING_EVIDENCE_DATABASE_URL") ||
            /SERVICE_ROLE|SUPABASE_SECRET|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO_API|MQTT_PUBLISH/i.test(
              key,
            ) ||
            (/^BILLING_/.test(key) && !allowedBilling.has(key)) ||
            /^(?:STAFF_|CUSTOMER_|CREDENTIAL_|PAYMENT_CUSTOMER_|INQUIRY_|INVITATION_)/.test(key)),
        ),
      ),
    )
  )
    return null;
  try {
    const appOrigin = z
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
      })
      .parse(env.APP_ORIGIN);
    const databaseUrl = env.BILLING_EVIDENCE_DATABASE_URL ?? "",
      database = new URL(databaseUrl),
      databaseCa = env.BILLING_EVIDENCE_DATABASE_CA_PEM ?? "";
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
    const webhookToken = brevoWebhookToken.parse(env.BILLING_WEBHOOK_TOKEN);
    const correlationKey = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(env.BILLING_PROVIDER_CORRELATION_SECRET);
    if (webhookToken === correlationKey) return null;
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
      .parse(env.BILLING_EVIDENCE_RATE_LIMIT_REST_URL);
    const budgetToken = z
      .string()
      .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
      .parse(env.BILLING_EVIDENCE_RATE_LIMIT_REST_TOKEN);
    return {
      appOrigin,
      databaseUrl,
      databaseCa,
      databaseHostname: database.hostname,
      webhookToken,
      correlationKey,
      budgetUrl,
      budgetToken,
      remindersReviewed:
        env.BILLING_EVIDENCE_REMINDERS_SQL_REVIEWED === "true" &&
        env.BILLING_EVIDENCE_REMINDERS_CORRELATION_REVIEWED === "true",
    };
  } catch {
    return null;
  }
}
