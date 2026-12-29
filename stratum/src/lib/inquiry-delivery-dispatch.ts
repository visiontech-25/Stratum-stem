import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac } from "node:crypto";
import { z } from "zod";
import { inquiryDeliveryState } from "../server/backend/contracts/inquiry";
import { boundedResponseBytes } from "../server/backend/security/http";

export const inquiryDeliveryReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("evidence_recorded"),
    id: z.string().uuid(),
    delivery: inquiryDeliveryState,
  }),
  z.strictObject({ state: z.literal("unknown") }),
  z.strictObject({ state: z.literal("denied") }),
]);

/** Configuration-only send availability; remote isolation/domain/provider evidence still needs review.
 * @returns False until all named send prerequisites and fixed contact/key values are supplied; no provider call.
 */
export function inquirySendingConfigured(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  if (
    [
      "INQUIRY_DELIVERY_DISPATCH_REVIEWED",
      "INQUIRY_EMAIL_REVIEWED",
      "INQUIRY_SENDER_DOMAIN_REVIEWED",
      "INQUIRY_SENDER_ALIGNMENT_REVIEWED",
      "INQUIRY_FREE_EMAIL_REVIEWED",
      "INQUIRY_PROVIDER_EVIDENCE_REVIEWED",
      "INQUIRY_WEBHOOK_REVIEWED",
    ].some((key) => environment[key] !== "true")
  )
    return false;
  const sender = z
    .string()
    .email()
    .max(254)
    .regex(/^[\x21-\x7e]+$/)
    .safeParse(environment.INQUIRY_SENDER_EMAIL);
  return (
    sender.success &&
    sender.data === environment.INQUIRY_ORGANISATION_CONTACT_EMAIL &&
    /^[A-Za-z0-9_-]{43,128}$/.test(environment.INQUIRY_DELIVERY_KEY ?? "") &&
    /^[A-Za-z0-9_-]{43,128}$/.test(environment.INQUIRY_PROVIDER_CORRELATION_SECRET ?? "")
  );
}

/** Dispatches exactly one staff-authorized stored message to a fixed isolated function, never a mail relay.
 * @returns Provider acceptance evidence or unknown/denied; no retry and no recipient/body authority.
 * @remarks Process isolation must be independently established before this capability can be configured.
 */
export async function dispatchInquiryMessage(messageId: string, request: Request) {
  let attempted = false;
  try {
    if (runtimeEnvironment().INQUIRY_DELIVERY_DISPATCH_REVIEWED !== "true")
      return { state: "denied" } as const;
    const origin = process.env.APP_ORIGIN ?? "",
      url = new URL(origin);
    if (url.origin !== origin || url.protocol !== "https:" || url.username || url.password)
      return { state: "denied" } as const;
    const secret = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(process.env.INQUIRY_DELIVERY_KEY);
    const body = JSON.stringify({
      messageId: z.string().uuid().parse(messageId),
      expiresAt: Date.now() + 45000,
    });
    if (request.signal.aborted) return { state: "denied" } as const;
    attempted = true;
    const response = await fetch(`${origin}/v1/inquiry-delivery`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(24000)]),
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "x-stratum-delivery": createHmac("sha256", secret).update(body).digest("hex"),
      },
      body,
    });
    const result = inquiryDeliveryReply.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await boundedResponseBytes(response, 4096, 2000, request.signal),
        ),
      ),
    );
    if (
      (result.state === "evidence_recorded" &&
        (response.status !== 200 ||
          result.id !== messageId ||
          !["provider_accepted", "provider_delivered", "failed", "bounced", "complained"].includes(
            result.delivery,
          ))) ||
      (result.state === "unknown" && response.status !== 503)
    )
      throw new Error("Invalid delivery evidence.");
    return result;
  } catch {
    return { state: attempted ? "unknown" : "denied" } as const;
  }
}
