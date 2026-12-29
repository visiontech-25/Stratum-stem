import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { isIP } from "node:net";
import { z } from "zod";
import { readPublishedLegal } from "./public-legal-reader";

const origin = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return (
      url.origin === value &&
      url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.hostname.includes(".") &&
      !isIP(url.hostname)
    );
  });
/** Public BFF optional analytics configuration; no database or payment credential is allowed.
 * @param env Separate opt-in/privacy/ingress/abuse/retention/test-exclusion approvals and narrow server-only transport values.
 * @returns Null until all reviews/values are valid. Preview/local traffic cannot enable this HTTPS-only integration.
 */
export function publicVisitConfiguration(env: Readonly<Record<string, string | undefined>>) {
  if (
    [
      "VISITS_PUBLIC_REVIEWED",
      "VISITS_PRIVACY_REVIEWED",
      "VISITS_INGRESS_REVIEWED",
      "VISITS_ABUSE_REVIEWED",
      "VISITS_RETENTION_REVIEWED",
      "VISITS_NETWORK_INGRESS_REVIEWED",
      "VISITS_TEST_EXCLUSION_REVIEWED",
    ].some((key) => env[key] !== "true")
  )
    return null;
  if ((env.NETLIFY && env.CONTEXT !== "production") || env.VISITS_TRAFFIC_CLASS !== "live")
    return null;
  if (
    Object.entries(env).some(
      ([key, value]) =>
        value &&
        /DATABASE_URL|SERVICE_ROLE|SUPABASE_SECRET|GOOGLE_CLIENT_SECRET|PAYSTACK_SECRET|SMTP|MQTT_PUBLISH|BUILD_HOOK|DEPLOY_TOKEN/i.test(
          key,
        ),
    )
  )
    return null;
  try {
    const appOrigin = origin.parse(env.NEXT_PUBLIC_APP_ORIGIN),
      backendOrigin = origin.parse(env.VISITS_BACKEND_ORIGIN);
    if (appOrigin === backendOrigin) return null;
    const rateLimitUrl = z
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
      .parse(env.VISITS_RATE_LIMIT_REST_URL);
    const hmacKey = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .parse(env.VISITS_HMAC_KEY);
    if (
      Buffer.from(hmacKey, "base64url").length !== 32 ||
      Buffer.from(hmacKey, "base64url").toString("base64url") !== hmacKey
    )
      return null;
    return {
      appOrigin,
      backendOrigin,
      hmacKey,
      rateLimitUrl,
      rateLimitToken: z
        .string()
        .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
        .parse(env.VISITS_RATE_LIMIT_REST_TOKEN),
      networkHeader: z
        .enum(["cf-connecting-ip", "x-real-ip"])
        .parse(env.VISITS_TRUSTED_NETWORK_HEADER),
      privacyDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(env.VISITS_PRIVACY_DIGEST),
    };
  } catch {
    return null;
  }
}

/** Optional preference UI receives only the current reviewed public privacy digest, never transport credentials.
 * @returns Null unless live configuration and actually published effective privacy evidence match; reading grants no consent.
 */
export async function readVisitPresentation(): Promise<{ privacyDigest: string } | null> {
  const config = publicVisitConfiguration(runtimeEnvironment());
  if (!config) return null;
  const result = await readPublishedLegal();
  if (
    result.state !== "published" ||
    !result.documents.some(
      (document) => document.kind === "privacy" && document.digest === config.privacyDigest,
    )
  )
    return null;
  return { privacyDigest: config.privacyDigest };
}
