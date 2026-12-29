import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { readInvitationDeliveryConfiguration } from "../security/invitation-delivery-configuration";
import { verifyBrevoWebhook } from "../security/brevo-evidence";
import { invitationWebhookEvidence } from "../security/invitation-provider-evidence";
import { recordInvitationEvidence } from "../database/invitation-delivery-operations";
import { boundedBytes, CustomerDenied, privateJson } from "../security/http";
/** Dedicated Brevo custom-header authentication followed by exact-attempt correlation and durable event deduplication.
 * @returns Generic evidence acknowledgment; provider webhook retries reconcile evidence only, never another send.
 * @remarks Reuses provider-format mechanics, not inquiry secrets, contacts, database functions or authority.
 */
export async function handleInvitationWebhook(request: Request): Promise<Response> {
  let dispatched = false;
  try {
    const config = readInvitationDeliveryConfiguration(runtimeEnvironment());
    if (!config) throw new CustomerDenied(503);
    const url = new URL(request.url);
    if (
      url.origin !== config.appOrigin ||
      url.pathname !== "/v1/invitation-webhook" ||
      url.search ||
      request.method !== "POST" ||
      request.headers.get("host") !== new URL(config.appOrigin).host ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        request.headers.get("content-type") ?? "",
      )
    )
      throw new CustomerDenied(403);
    verifyBrevoWebhook(request.headers, config.webhookToken);
    const bytes = await boundedBytes(request, 16384, 3000);
    const evidence = invitationWebhookEvidence(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      config.correlationKey,
    );
    dispatched = true;
    const result = await recordInvitationEvidence(config, request, evidence);
    return privateJson(
      { state: result.state === "evidence_recorded" ? "recorded" : result.state },
      result.state === "evidence_recorded" ? 200 : 503,
    );
  } catch (error) {
    return privateJson(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof CustomerDenied ? error.status : 400,
    );
  }
}
