import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { z } from "zod";
import {
  readStaffRuntimeConfiguration,
  type StaffRuntimeConfiguration,
} from "../../../lib/staff-runtime-configuration";

export type InquiryCapability = "intake" | "staff" | "delivery";
export type InquiryDatabaseConfiguration = Readonly<{
  capability: InquiryCapability;
  databaseUrl: string;
  databaseHostname: string;
  databaseCa: string;
}>;
const origin = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.origin === value &&
      !url.username &&
      !url.password &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    );
  });

/** Parses one isolated inquiry capability, never a universally credentialed router.
 * @returns Null for absent review gates, invalid TLS configuration or conflicting database/provider authority.
 * @remarks These checks are defense-in-depth, not proof of Netlify Free per-function isolation.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function inquiryDatabaseConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
  capability: InquiryCapability,
): InquiryDatabaseConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  const prefix = `INQUIRY_${capability.toUpperCase()}`;
  if (
    [
      "INQUIRY_SQL_REVIEWED",
      "INQUIRY_EVIDENCE_PRIVACY_SQL_REVIEWED",
      `${prefix}_PROCESS_ISOLATION_REVIEWED`,
      "INQUIRY_RETENTION_REVIEWED",
    ].some((key) => !adminReviewComplete(environment, key))
  )
    return null;
  const field = `${prefix}_DATABASE_URL`;
  if (
    Object.entries(environment).some(([key, value]) =>
      adminRuntimeCredentialConflict(
        environment,
        key,
        value,
        Boolean(
          value &&
          ((key.endsWith("DATABASE_URL") && key !== field) ||
            /SERVICE_ROLE|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|MQTT_PUBLISH|RESEND|SMTP/i.test(
              key,
            ) ||
            (/BREVO/i.test(key) &&
              (capability !== "delivery" ||
                !["INQUIRY_BREVO_API_KEY", "INQUIRY_BREVO_CONTRACT_REVIEWED"].includes(key)))),
        ),
      ),
    )
  )
    return null;
  if (capability === "delivery" && environment.INQUIRY_BREVO_CONTRACT_REVIEWED !== "true")
    return null;
  try {
    const databaseUrl = environment[field] ?? "",
      databaseCa = environment[`${prefix}_DATABASE_CA_PEM`] ?? "";
    const url = new URL(databaseUrl);
    if (
      url.protocol !== "postgresql:" ||
      !url.hostname ||
      !url.username ||
      !url.password ||
      url.search ||
      url.hash ||
      !/^\/[A-Za-z0-9_-]+$/.test(url.pathname) ||
      ["postgres", "service_role", "stratum_migrator", "stratum_bootstrap"].includes(
        decodeURIComponent(url.username),
      ) ||
      !databaseCa.includes("-----BEGIN CERTIFICATE-----")
    )
      return null;
    return { capability, databaseUrl, databaseHostname: url.hostname, databaseCa };
  } catch {
    return null;
  }
}

/** Existing staff Auth/private-session prerequisites with only the inquiry staff database substituted.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function inquiryStaffConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): StaffRuntimeConfiguration | null {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  if (environment.INQUIRY_MFA_BINDING_REVIEWED !== "true") return null;
  const database = inquiryDatabaseConfiguration(environment, "staff");
  if (!database) return null;
  try {
    const config = readStaffRuntimeConfiguration({
      ...environment,
      STAFF_DATABASE_URL: database.databaseUrl,
      STAFF_DATABASE_CA_PEM: database.databaseCa,
    });
    return config.state === "enabled" ? config : null;
  } catch {
    return null;
  }
}

/** Fixed public-to-admin ingress and shared short-lived abuse-store configuration; no customer identity required.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function inquiryIntakeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
) {
  environment = sharedSupabaseDatabaseEnvironment(environment);
  const database = inquiryDatabaseConfiguration(environment, "intake");
  if (
    !database ||
    [
      "INQUIRY_INGRESS_REVIEWED",
      "INQUIRY_ABUSE_REVIEWED",
      "INQUIRY_CONTACT_CONFIRMATION_REVIEWED",
    ].some((key) => !adminReviewComplete(environment, key))
  )
    return null;
  try {
    const backendOrigin = origin.parse(environment.APP_ORIGIN),
      appOrigin = origin.parse(environment.INQUIRY_PUBLIC_ORIGIN);
    const ingressKey = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(environment.INQUIRY_INGRESS_KEY);
    const budgetSecret = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(environment.INQUIRY_BUDGET_SECRET);
    const budgetUrl = z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value);
        return (
          url.protocol === "https:" &&
          url.hostname.endsWith(".upstash.io") &&
          !url.port &&
          !url.username &&
          !url.password &&
          url.pathname === "/" &&
          !url.search &&
          !url.hash
        );
      })
      .parse(environment.INQUIRY_RATE_LIMIT_REST_URL);
    const budgetToken = z
      .string()
      .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
      .parse(environment.INQUIRY_RATE_LIMIT_REST_TOKEN);
    return {
      ...database,
      backendOrigin,
      appOrigin,
      ingressKey,
      budgetSecret,
      budgetUrl,
      budgetToken,
    };
  } catch {
    return null;
  }
}
