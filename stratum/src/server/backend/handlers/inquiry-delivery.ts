import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { inquiryDatabaseConfiguration } from "../security/inquiry-configuration";
import { claimInquiryDelivery, recordInquiryDelivery } from "../database/inquiry-operations";
import { inquiryAttemptBinding } from "../security/inquiry-provider-evidence";
import { brevoApiKey, brevoMessageId, brevoProviderBinding } from "../security/brevo-evidence";
import { boundedBytes, boundedResponseBytes, CustomerDenied, privateJson } from "../security/http";

const command = z.strictObject({
  messageId: z.string().uuid(),
  expiresAt: z.number().int().positive(),
});

/** Isolated fixed Brevo plain-text sender; recipient/body come only from the native claimed message.
 * @returns Separate provider acceptance versus unknown evidence, never inbox or exactly-once delivery.
 * @remarks Claim commits before network work; lost claim/send/evidence is never automatically retried.
 * Sender must exactly match the configured public organisation contact; no CC/BCC/HTML/attachments.
 */
export async function handleInquiryDelivery(request: Request): Promise<Response> {
  let claimDispatched = false;
  try {
    const env = runtimeEnvironment(),
      config = inquiryDatabaseConfiguration(env, "delivery");
    if (
      !config ||
      [
        "INQUIRY_EMAIL_REVIEWED",
        "INQUIRY_SENDER_DOMAIN_REVIEWED",
        "INQUIRY_SENDER_ALIGNMENT_REVIEWED",
        "INQUIRY_FREE_EMAIL_REVIEWED",
        "INQUIRY_PROVIDER_EVIDENCE_REVIEWED",
        "INQUIRY_WEBHOOK_REVIEWED",
      ].some((key) => env[key] !== "true")
    )
      throw new CustomerDenied(503);
    const sender = z
      .string()
      .email()
      .max(254)
      .regex(/^[\x21-\x7e]+$/)
      .parse(env.INQUIRY_SENDER_EMAIL);
    if (sender !== env.INQUIRY_ORGANISATION_CONTACT_EMAIL) throw new CustomerDenied(503);
    const apiKey = brevoApiKey.parse(env.INQUIRY_BREVO_API_KEY);
    const secret = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(env.INQUIRY_DELIVERY_KEY);
    const fixedOrigin = z
      .string()
      .url()
      .refine((value) => {
        const parsed = new URL(value);
        return (
          parsed.origin === value &&
          parsed.protocol === "https:" &&
          !parsed.username &&
          !parsed.password
        );
      });
    const appOrigin = fixedOrigin.parse(env.APP_ORIGIN),
      publicOrigin = fixedOrigin.parse(env.INQUIRY_PUBLIC_ORIGIN);
    if (appOrigin === publicOrigin) throw new CustomerDenied(503);
    const url = new URL(request.url);
    if (
      url.origin !== appOrigin ||
      url.pathname !== "/v1/inquiry-delivery" ||
      url.search ||
      request.method !== "POST" ||
      request.headers.get("host") !== new URL(appOrigin).host ||
      request.headers.get("origin") !== appOrigin ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      request.headers.get("content-type") !== "application/json"
    )
      throw new CustomerDenied(403);
    const bytes = await boundedBytes(request, 512, 3000),
      signature = request.headers.get("x-stratum-delivery") ?? "";
    const expected = createHmac("sha256", secret).update(bytes).digest("hex");
    if (
      !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
    )
      throw new CustomerDenied(403);
    const parsed = command.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
    if (parsed.expiresAt <= Date.now() || parsed.expiresAt > Date.now() + 60000)
      throw new CustomerDenied(403);
    const token = randomBytes(32).toString("base64url"),
      tokenDigest = createHash("sha256").update(token).digest("hex");
    // Native function expects a token digest for verification only; message kind is not caller authority.
    const attemptId = randomUUID();
    const correlation = inquiryAttemptBinding(
      parsed.messageId,
      attemptId,
      env.INQUIRY_PROVIDER_CORRELATION_SECRET ?? "",
    );
    claimDispatched = true;
    const result = await claimInquiryDelivery(
      config,
      request,
      parsed.messageId,
      attemptId,
      tokenDigest,
    );
    if (result.state !== "claimed")
      return privateJson(result, result.state === "unknown" ? 503 : 409);
    if (request.signal.aborted || parsed.expiresAt <= Date.now())
      return privateJson({ state: "unknown" }, 503);
    const text =
      result.kind === "reply"
        ? result.text
        : `Confirm this reply address for a recent inquiry. This grants no account access and reveals no earlier messages. If you did not request contact, ignore this email.\n\n${publicOrigin}/inquiry/confirm#${token}`;
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        "api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      body: JSON.stringify({
        sender: { email: sender },
        to: [{ email: result.email }],
        subject:
          result.kind === "reply" ? "Reply to your inquiry" : "Confirm your inquiry reply address",
        textContent: text,
        headers: { "X-Mailin-custom": `inquiry:${result.id}:${attemptId}:${correlation}` },
      }),
    });
    if (response.status !== 201) return privateJson({ state: "unknown" }, 503);
    const provider = z
      .strictObject({ messageId: brevoMessageId })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            await boundedResponseBytes(response, 4096, 3000, request.signal),
          ),
        ),
      );
    const evidence = await recordInquiryDelivery(
      config,
      request,
      result.id,
      attemptId,
      brevoProviderBinding(provider.messageId),
    );
    return privateJson(
      evidence.state === "evidence_recorded"
        ? { state: "evidence_recorded", id: evidence.id, delivery: evidence.delivery }
        : evidence,
      evidence.state === "evidence_recorded" ? 200 : 503,
    );
  } catch {
    return privateJson({ state: claimDispatched ? "unknown" : "denied" }, 503);
  }
}
