import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { invitationDeliveryCommand } from "../contracts/invitation-delivery";
import { readInvitationDeliveryConfiguration } from "../security/invitation-delivery-configuration";
import { invitationAttemptBinding } from "../security/invitation-provider-evidence";
import { brevoMessageId, brevoProviderBinding } from "../security/brevo-evidence";
import {
  claimInvitationDelivery,
  recordInvitationEvidence,
} from "../database/invitation-delivery-operations";
import { openInvitationToken } from "../../../lib/invitation-envelope";
import { boundedBytes, boundedResponseBytes, CustomerDenied, privateJson } from "../security/http";

/** One isolated fixed sender: commits an exact authorized native claim before decrypting and sending once.
 * @returns Sanitized provider evidence or unknown/denied; no bearer credentials, recipient data or acceptance claim.
 * @remarks No arbitrary recipient, HTML, attachments, retries, privileged Auth invite or identity provisioning.
 */
export async function handleInvitationDelivery(request: Request): Promise<Response> {
  let dispatched = false;
  try {
    const config = readInvitationDeliveryConfiguration(runtimeEnvironment());
    if (!config || runtimeEnvironment().INVITATION_RECIPIENT_ACCEPTANCE_REVIEWED !== "true")
      throw new CustomerDenied(503);
    const url = new URL(request.url);
    if (
      url.origin !== config.appOrigin ||
      url.pathname !== "/v1/invitation-delivery" ||
      url.search ||
      request.method !== "POST" ||
      request.headers.get("host") !== new URL(config.appOrigin).host ||
      request.headers.get("origin") !== config.appOrigin ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      request.headers.get("content-type") !== "application/json"
    )
      throw new CustomerDenied(403);
    const bytes = await boundedBytes(request, 512, 3000),
      supplied = request.headers.get("x-stratum-invitation-delivery") ?? "";
    const expected = createHmac("sha256", config.dispatchKey).update(bytes).digest("hex");
    if (
      !/^[a-f0-9]{64}$/.test(supplied) ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
    )
      throw new CustomerDenied(403);
    const command = invitationDeliveryCommand.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
    if (command.expiresAt <= Date.now() || command.expiresAt > Date.now() + 60000)
      throw new CustomerDenied(403);
    const attemptId = randomUUID(),
      correlation = invitationAttemptBinding(command.id, attemptId, config.correlationKey);
    dispatched = true;
    const claim = await claimInvitationDelivery(
      config,
      request,
      command.id,
      command.version,
      attemptId,
    );
    if (claim.state !== "claimed") return privateJson(claim, claim.state === "unknown" ? 503 : 409);
    if (request.signal.aborted || command.expiresAt <= Date.now())
      return privateJson({ state: "unknown" }, 503);
    const token = openInvitationToken(
      claim.id,
      claim.tokenVersion,
      claim.tokenEnvelope,
      claim.tokenDigest,
      config.envelopeKey,
    );
    const text = `You have a pending staff invitation. It grants no operational access until you sign in as the exact intended verified identity and complete current terms and authenticator requirements. If you did not expect this invitation, ignore this email.\n\n${config.appOrigin}/invitation/accept#${claim.id}.${token}`;
    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
      headers: {
        "api-key": config.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: config.sender },
        to: [{ email: claim.email }],
        subject: "Pending staff invitation",
        textContent: text,
        headers: { "X-Mailin-custom": `invitation:${claim.id}:${attemptId}:${correlation}` },
      }),
    });
    // Non-201 is not definitive failure: network/provider processing may already have happened.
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
    const evidence = await recordInvitationEvidence(config, request, {
      id: claim.id,
      attemptId,
      providerId: brevoProviderBinding(provider.messageId),
      eventId: `acceptance/${attemptId}`,
      kind: "provider_accepted",
      occurredAt: new Date().toISOString(),
    });
    return privateJson(evidence, evidence.state === "evidence_recorded" ? 200 : 503);
  } catch (error) {
    return privateJson(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof CustomerDenied ? error.status : 400,
    );
  }
}
