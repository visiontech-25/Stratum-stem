import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { z } from "zod";
import { brevoApiKey, brevoWebhookToken } from "./brevo-evidence";
/** Dedicated delivery database/TLS configuration, not staff Auth or universal database authority. */
export type InvitationDeliveryConfiguration = Readonly<{
  databaseUrl: string;
  databaseHostname: string;
  databaseCa: string;
  appOrigin: string;
  dispatchKey: string;
  envelopeKey: string;
  correlationKey: string;
  webhookToken: string;
  sender: string;
  apiKey: string;
}>;
/** Parses the isolated fixed invitation sender/evidence runtime; all reviews default off.
 * @returns Null on conflicting secrets, absent reviews, invalid origin/TLS/key/sender or noncanonical envelope key.
 * @remarks Review flags do not prove Netlify Free secret isolation, domain ownership or mail delivery.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function readInvitationDeliveryConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): InvitationDeliveryConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "INVITATION_DELIVERY_SQL_REVIEWED",
      "INVITATION_DELIVERY_PROCESS_ISOLATION_REVIEWED",
      "INVITATION_DELIVERY_DISPATCH_REVIEWED",
      "INVITATION_EMAIL_REVIEWED",
      "INVITATION_SENDER_DOMAIN_REVIEWED",
      "INVITATION_SENDER_ALIGNMENT_REVIEWED",
      "INVITATION_FREE_EMAIL_REVIEWED",
      "INVITATION_PROVIDER_EVIDENCE_REVIEWED",
      "INVITATION_WEBHOOK_REVIEWED",
      "INVITATION_ENVELOPE_REVIEWED",
      "INVITATION_BREVO_CONTRACT_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "INVITATION_DELIVERY_DATABASE_URL") ||
            /SERVICE_ROLE|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|MQTT_PUBLISH/i.test(
              key,
            ) ||
            (/BREVO/i.test(key) &&
              key !== "INVITATION_BREVO_API_KEY" &&
              key !== "INVITATION_BREVO_CONTRACT_REVIEWED")),
        ),
      ),
    )
  )
    return null;
  try {
    const databaseUrl = env.INVITATION_DELIVERY_DATABASE_URL ?? "",
      databaseCa = env.INVITATION_DELIVERY_DATABASE_CA_PEM ?? "",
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
    const appOrigin = z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value);
        return url.origin === value && url.protocol === "https:" && !url.username && !url.password;
      })
      .parse(env.APP_ORIGIN);
    const boundedKey = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);
    const dispatchKey = boundedKey.parse(env.INVITATION_DELIVERY_KEY),
      correlationKey = boundedKey.parse(env.INVITATION_PROVIDER_CORRELATION_SECRET);
    const envelopeKey = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .parse(env.INVITATION_ENVELOPE_KEY);
    if (
      Buffer.from(envelopeKey, "base64url").length !== 32 ||
      Buffer.from(envelopeKey, "base64url").toString("base64url") !== envelopeKey
    )
      return null;
    const webhookToken = brevoWebhookToken.parse(env.INVITATION_WEBHOOK_TOKEN);
    const sender = z
      .string()
      .email()
      .max(254)
      .regex(/^[\x21-\x7e]+$/)
      .parse(env.INVITATION_SENDER_EMAIL);
    if (sender !== env.INVITATION_ORGANISATION_CONTACT_EMAIL) return null;
    const apiKey = brevoApiKey.parse(env.INVITATION_BREVO_API_KEY);
    return {
      databaseUrl,
      databaseHostname: database.hostname,
      databaseCa,
      appOrigin,
      dispatchKey,
      envelopeKey,
      correlationKey,
      webhookToken,
      sender,
      apiKey,
    };
  } catch {
    return null;
  }
}
