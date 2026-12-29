import { sharedSupabaseDatabaseEnvironment } from "../../../lib/supabase-database-configuration";
import {
  adminReviewComplete,
  adminRuntimeCredentialConflict,
} from "../../../lib/admin-runtime-boundary";
import "server-only";
import { z } from "zod";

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
const secret = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);
/** Fixed isolated cache-delivery configuration; no content/Auth/provider/deploy authority or arbitrary destination. */
export type CacheDeliveryConfiguration = Readonly<{
  databaseUrl: string;
  databaseHostname: string;
  databaseCa: string;
  appOrigin: string;
  publicOrigin: string;
  deliveryKey: string;
  revalidateSecret: string;
  budgetUrl: string;
  budgetToken: string;
}>;
/** Parses default-off cache-only prerequisites; no network or SQL execution.
 * @param env Server environment; values remain private.
 * @returns Null for missing real reviews, non-TLS configuration or other populated privileged authority.
 * @remarks Parsing cannot prove Netlify Free per-function isolation, quotas or withdrawal guarantees.
 * @remarks The explicitly reviewed shared admin boundary is supported through admin-runtime-boundary;
 * capability reviews and native authorization remain independent.
 * @remarks Shared Supabase endpoint/CA defaults retain capability LOGIN credentials and optional URL overrides.
 */
export function cacheDeliveryConfiguration(
  env: Readonly<Record<string, string | undefined>>,
): CacheDeliveryConfiguration | null {
  env = sharedSupabaseDatabaseEnvironment(env);
  if (
    [
      "CACHE_INVALIDATION_SQL_REVIEWED",
      "CACHE_DELIVERY_PROCESS_ISOLATION_REVIEWED",
      "CACHE_DELIVERY_REVIEWED",
      "CACHE_DELIVERY_FREE_BUDGET_REVIEWED",
      "CACHE_DELIVERY_ABUSE_REVIEWED",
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
          ((key.endsWith("DATABASE_URL") && key !== "CACHE_DELIVERY_DATABASE_URL") ||
            /SERVICE_ROLE|SUPABASE_SECRET|SECRET_KEYS?|DEPLOY_TOKEN|BUILD_HOOK|PAYSTACK|SMTP|RESEND|BREVO|MQTT_PUBLISH/i.test(
              key,
            )),
        ),
      ),
    )
  )
    return null;
  try {
    const databaseUrl = env.CACHE_DELIVERY_DATABASE_URL ?? "",
      databaseCa = env.CACHE_DELIVERY_DATABASE_CA_PEM ?? "",
      url = new URL(databaseUrl);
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
    const appOrigin = origin.parse(env.APP_ORIGIN),
      publicOrigin = origin.parse(env.CACHE_PUBLIC_ORIGIN);
    const deliveryKey = secret.parse(env.CACHE_DELIVERY_KEY),
      revalidateSecret = secret.parse(env.CACHE_REVALIDATE_SECRET);
    if (appOrigin === publicOrigin || deliveryKey === revalidateSecret) return null;
    const budgetUrl = z
      .string()
      .url()
      .refine((value) => {
        const rate = new URL(value);
        return (
          rate.protocol === "https:" &&
          rate.hostname.endsWith(".upstash.io") &&
          !rate.port &&
          !rate.username &&
          !rate.password &&
          rate.pathname === "/" &&
          !rate.search &&
          !rate.hash
        );
      })
      .parse(env.CACHE_DELIVERY_RATE_LIMIT_REST_URL);
    const budgetToken = z
      .string()
      .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
      .parse(env.CACHE_DELIVERY_RATE_LIMIT_REST_TOKEN);
    return {
      databaseUrl,
      databaseHostname: url.hostname,
      databaseCa,
      appOrigin,
      publicOrigin,
      deliveryKey,
      revalidateSecret,
      budgetUrl,
      budgetToken,
    };
  } catch {
    return null;
  }
}
