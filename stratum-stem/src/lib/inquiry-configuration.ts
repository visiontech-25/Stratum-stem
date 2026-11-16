import "server-only";
import { getPublicContact } from "./public-contact";
import { z } from "zod";
import { requireAccountHost } from "./account-request-security";
import type { InquiryPresentation } from "./inquiry-contract";
import { academyPlanSelection } from "./inquiry-request";

const inquiryPaths = [
  "/",
  "/contact",
  "/inquiry/confirm",
  "/studio/brief",
  "/academy/book",
  "/workshop-visit",
] as const;
type InquiryPath = (typeof inquiryPaths)[number];
export const INQUIRY_DOCUMENT_HEADER = "x-inquiry-document";
export const INQUIRY_PATH_HEADER = "x-inquiry-path";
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
const secret = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);

/** Account-free fixed intake configuration; no database, privileged Auth or mail-provider credential.
 * @returns Null until privacy, durable abuse, ingress, retention and confirmation are reviewed.
 * @remarks Reviewed raw network-header provenance and Free credential isolation are not established by parsing.
 */
export function publicInquiryConfiguration(env: Readonly<Record<string, string | undefined>>) {
  if (
    [
      "INQUIRY_PUBLIC_REVIEWED",
      "INQUIRY_PRIVACY_REVIEWED",
      "INQUIRY_ABUSE_REVIEWED",
      "INQUIRY_NETWORK_INGRESS_REVIEWED",
      "INQUIRY_INGRESS_REVIEWED",
      "INQUIRY_RETENTION_REVIEWED",
      "INQUIRY_CONTACT_CONFIRMATION_REVIEWED",
    ].some((key) => env[key] !== "true")
  )
    return null;
  if (
    Object.entries(env).some(
      ([key, value]) =>
        value &&
        /DATABASE_URL|SERVICE_ROLE|SUPABASE_SECRET|GOOGLE_CLIENT_SECRET|PAYSTACK_SECRET|RESEND_API|SMTP|MQTT_PUBLISH|BUILD_HOOK|DEPLOY_TOKEN/i.test(
          key,
        ),
    )
  )
    return null;
  try {
    const appOrigin = origin.parse(env.NEXT_PUBLIC_APP_ORIGIN),
      backendOrigin = origin.parse(env.INQUIRY_BACKEND_ORIGIN);
    const contact = getPublicContact({ ...env });
    if (!contact.email || contact.email !== env.INQUIRY_ORGANISATION_CONTACT_EMAIL) return null;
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
      .parse(env.INQUIRY_RATE_LIMIT_REST_URL);
    return {
      appOrigin,
      backendOrigin,
      csrfSecret: secret.parse(env.INQUIRY_CSRF_SECRET),
      ingressKey: secret.parse(env.INQUIRY_INGRESS_KEY),
      rateLimitUrl,
      rateLimitToken: z
        .string()
        .regex(/^[A-Za-z0-9_=-]{20,4096}$/)
        .parse(env.INQUIRY_RATE_LIMIT_REST_TOKEN),
      networkHeader: z
        .enum(["cf-connecting-ip", "x-real-ip"])
        .parse(env.INQUIRY_TRUSTED_NETWORK_HEADER),
      turnstileSecret: z
        .string()
        .regex(/^[A-Za-z0-9_-]{20,2048}$/)
        .parse(env.INQUIRY_TURNSTILE_SECRET),
      siteKey: z
        .string()
        .regex(/^[A-Za-z0-9_-]{20,128}$/)
        .parse(env.NEXT_PUBLIC_INQUIRY_TURNSTILE_SITE_KEY),
      secureCookies: new URL(appOrigin).protocol === "https:",
    };
  } catch {
    return null;
  }
}

/** Presentation-only document eligibility; no providers or authority.
 * Only canonical /academy/book?plan=PUBLIC_UUID&version=POSITIVE_VERSION may carry a query;
 * duplicates, extra keys and queries on other intake pages do not receive CAPTCHA presentation.
 */
export function inquiryDocument(
  request: Request,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  try {
    const url = new URL(request.url),
      config = publicInquiryConfiguration(env);
    const selection = academyPlanSelection.safeParse(Object.fromEntries(url.searchParams));
    const allowedQuery =
      url.pathname === "/academy/book" &&
      [...url.searchParams].length === 2 &&
      selection.success &&
      url.search === `?plan=${selection.data.plan}&version=${selection.data.version}`;
    if (
      !config ||
      env.INQUIRY_PRESENTATION_REVIEWED !== "true" ||
      request.method !== "GET" ||
      (url.search !== "" && !allowedQuery) ||
      !inquiryPaths.some((path) => path === url.pathname) ||
      request.headers.get("sec-fetch-dest") !== "document" ||
      request.headers.get("sec-fetch-mode") !== "navigate"
    )
      return false;
    requireAccountHost(request, config.appOrigin);
    return true;
  } catch {
    return false;
  }
}

/** Exposes only the Proxy-bound document nonce, never configuration credentials or authority. */
export function inquiryPresentation(
  headers: Pick<Headers, "get">,
  env: Readonly<Record<string, string | undefined>>,
  path: InquiryPath,
): InquiryPresentation {
  const config = publicInquiryConfiguration(env),
    nonce = headers.get("x-nonce");
  if (
    !config ||
    env.INQUIRY_PRESENTATION_REVIEWED !== "true" ||
    !nonce ||
    !/^[A-Za-z0-9+/]{32}$/.test(nonce) ||
    headers.get(INQUIRY_DOCUMENT_HEADER) !== nonce ||
    headers.get(INQUIRY_PATH_HEADER) !== path ||
    headers.get("host") !== new URL(config.appOrigin).host ||
    headers.get("sec-fetch-dest") !== "document" ||
    headers.get("sec-fetch-mode") !== "navigate"
  )
    return { state: "disabled" };
  return { state: "ready", nonce };
}
