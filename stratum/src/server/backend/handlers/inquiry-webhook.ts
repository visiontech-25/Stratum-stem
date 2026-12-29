import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { inquiryDatabaseConfiguration } from "../security/inquiry-configuration";
import { inquiryWebhookEvidence } from "../security/inquiry-provider-evidence";
import { verifyBrevoWebhook } from "../security/brevo-evidence";
import { recordInquiryEvidence } from "../database/inquiry-operations";
import { boundedBytes, CustomerDenied, privateJson } from "../security/http";

/** Accepts bounded Brevo events authenticated by a dedicated custom header for a MAC-bound native attempt.
 * @returns A generic acknowledged evidence state; unavailable/unknown results remain retryable provider failures.
 * @remarks No cookies, arbitrary recipient/body/lookup, raw provider payload persistence or automatic resend.
 * Provider webhook retries deduplicate under native locks; they never repeat the provider send.
 */
export async function handleInquiryWebhook(request: Request): Promise<Response> {
  let dispatched = false;
  try {
    const env = runtimeEnvironment(),
      config = inquiryDatabaseConfiguration(env, "delivery"),
      url = new URL(request.url);
    if (
      !config ||
      env.INQUIRY_PROVIDER_EVIDENCE_REVIEWED !== "true" ||
      env.INQUIRY_WEBHOOK_REVIEWED !== "true"
    )
      throw new CustomerDenied(503);
    const origin = env.APP_ORIGIN ?? "",
      expected = new URL(origin);
    if (
      expected.origin !== origin ||
      expected.protocol !== "https:" ||
      expected.username ||
      expected.password ||
      url.origin !== origin ||
      url.pathname !== "/v1/inquiry-webhook" ||
      url.search ||
      request.method !== "POST" ||
      request.headers.get("host") !== expected.host ||
      request.headers.has("cookie") ||
      request.headers.has("content-encoding") ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
        request.headers.get("content-type") ?? "",
      )
    )
      throw new CustomerDenied(403);
    verifyBrevoWebhook(request.headers, env.INQUIRY_WEBHOOK_TOKEN ?? "");
    const bytes = await boundedBytes(request, 16384, 3000);
    const evidence = inquiryWebhookEvidence(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      env.INQUIRY_PROVIDER_CORRELATION_SECRET ?? "",
    );
    dispatched = true;
    const result = await recordInquiryEvidence(config, request, evidence);
    return privateJson(
      result.state === "evidence_recorded" ? { state: "recorded" } : { state: result.state },
      result.state === "evidence_recorded" ? 200 : 503,
    );
  } catch (error) {
    return privateJson(
      { state: dispatched ? "unknown" : "denied" },
      dispatched ? 503 : error instanceof CustomerDenied ? error.status : 400,
    );
  }
}
