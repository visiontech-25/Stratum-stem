import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac } from "node:crypto";
import {
  invitationDeliveryCommand,
  invitationDeliveryReply,
} from "../server/backend/contracts/invitation-delivery";
import { boundedResponseBytes } from "../server/backend/security/http";
/** Checks fixed invitation dispatch prerequisites only; does not prove remote Free process isolation or call a provider. */
export function invitationSendingConfigured(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (
    [
      "INVITATION_DELIVERY_SQL_REVIEWED",
      "INVITATION_DELIVERY_DISPATCH_REVIEWED",
      "INVITATION_EMAIL_REVIEWED",
      "INVITATION_SENDER_DOMAIN_REVIEWED",
      "INVITATION_SENDER_ALIGNMENT_REVIEWED",
      "INVITATION_FREE_EMAIL_REVIEWED",
      "INVITATION_PROVIDER_EVIDENCE_REVIEWED",
      "INVITATION_WEBHOOK_REVIEWED",
      "INVITATION_RECIPIENT_ACCEPTANCE_REVIEWED",
    ].some((key) => env[key] !== "true")
  )
    return false;
  try {
    const url = new URL(env.APP_ORIGIN ?? "");
    return (
      url.origin === env.APP_ORIGIN &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      /^[A-Za-z0-9_-]{43,128}$/.test(env.INVITATION_DELIVERY_KEY ?? "")
    );
  } catch {
    return false;
  }
}
/** Sends one exact native-authorized version to the fixed isolated sender; no browser recipient/token or automatic retry.
 * @returns Sanitized provider evidence or unknown/denied, never inbox or recipient membership acceptance.
 */
export async function dispatchInvitation(id: string, version: number, request: Request) {
  let dispatched = false;
  try {
    if (!invitationSendingConfigured(runtimeEnvironment()) || request.signal.aborted)
      return { state: "denied" } as const;
    const origin = process.env.APP_ORIGIN!,
      key = process.env.INVITATION_DELIVERY_KEY!;
    const body = JSON.stringify(
      invitationDeliveryCommand.parse({ id, version, expiresAt: Date.now() + 45000 }),
    );
    dispatched = true;
    const response = await fetch(`${origin}/v1/invitation-delivery`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(24000)]),
      body,
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "x-stratum-invitation-delivery": createHmac("sha256", key).update(body).digest("hex"),
      },
    });
    const reply = invitationDeliveryReply.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          await boundedResponseBytes(response, 4096, 2000, request.signal),
        ),
      ),
    );
    if (
      (reply.state === "evidence_recorded" &&
        (response.status !== 200 ||
          reply.id !== id ||
          ["unavailable", "queued", "attempted_unknown"].includes(reply.delivery))) ||
      (reply.state === "unknown" && response.status !== 503) ||
      (reply.state === "denied" && response.status < 400)
    )
      throw new Error("Invalid invitation delivery receipt.");
    return reply;
  } catch {
    return { state: dispatched ? "unknown" : "denied" } as const;
  }
}
