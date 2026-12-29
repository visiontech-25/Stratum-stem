import { runtimeEnvironment } from "@/lib/runtime-environment";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { inquirySubmission } from "../contracts/inquiry";
import { inquiryIntakeConfiguration } from "../security/inquiry-configuration";
import { submitInquiry, confirmInquiry } from "../database/inquiry-operations";
import { boundedBytes, boundedResponseBytes, CustomerDenied, privateJson } from "../security/http";

const budgetScript = `local denied=false
for i=1,#KEYS do
local count=redis.call('INCR',KEYS[i])
if count==1 then redis.call('EXPIRE',KEYS[i],tonumber(ARGV[i*2])) end
if count>tonumber(ARGV[i*2-1]) then denied=true end
end
if denied then return 0 end
return 1`;

/** Anonymous fixed ingress; revalidates the narrow BFF capability and durable budgets, never Auth membership.
 * @returns A nonauthorizing persisted receipt, confirmation or generic denial/unknown. No private inquiry read.
 * @remarks Raw ingress header provenance and Free durable-store isolation remain independent review gates.
 */
export async function handleInquiryIntake(request: Request): Promise<Response> {
  let attempted = false;
  try {
    const config = inquiryIntakeConfiguration(runtimeEnvironment());
    if (!config) throw new CustomerDenied(503);
    const url = new URL(request.url),
      expected = Buffer.from(config.ingressKey),
      received = Buffer.from(request.headers.get("x-stratum-ingress") ?? "");
    if (
      url.origin !== config.backendOrigin ||
      url.pathname !== "/v1/inquiries" ||
      url.search ||
      request.method !== "POST" ||
      request.headers.get("host") !== new URL(config.backendOrigin).host ||
      request.headers.get("origin") !== config.appOrigin ||
      expected.length !== received.length ||
      !timingSafeEqual(expected, received) ||
      request.headers.has("cookie") ||
      request.headers.has("authorization") ||
      request.headers.has("content-encoding") ||
      request.headers.get("content-type") !== "application/json"
    )
      throw new CustomerDenied(403);
    const network = request.headers.get("x-stratum-network") ?? "";
    if (!isIP(network) || network.length > 45) throw new CustomerDenied(403);
    const bytes = await boundedBytes(request, 20000, 4000);
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const submission = inquirySubmission.safeParse(parsed);
    const confirmation =
      !submission.success &&
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length === 2 &&
      "kind" in parsed &&
      parsed.kind === "confirm" &&
      "digest" in parsed &&
      typeof parsed.digest === "string" &&
      /^[a-f0-9]{64}$/.test(parsed.digest)
        ? parsed.digest
        : null;
    if (!submission.success && !confirmation) throw new CustomerDenied(400);
    const digest = (purpose: string, value: string) =>
      createHmac("sha256", config.budgetSecret)
        .update(`inquiry-v1:${purpose}:${value}`)
        .digest("hex");
    const tag = "{stratum-inquiries}";
    const keys = [
      `${tag}:global`,
      `${tag}:network:${digest("network", network)}`,
      `${tag}:contact:${digest("contact", submission.success ? submission.data.email.toLowerCase() : confirmation!)}`,
    ];
    const budget = await fetch(config.budgetUrl, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${config.budgetToken}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(4000)]),
      body: JSON.stringify([
        "EVAL",
        budgetScript,
        String(keys.length),
        ...keys,
        "100",
        "60",
        "5",
        "300",
        "3",
        "3600",
      ]),
    });
    const result: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        await boundedResponseBytes(budget, 4096, 3000, request.signal),
      ),
    );
    if (
      !budget.ok ||
      !result ||
      typeof result !== "object" ||
      Object.keys(result).length !== 1 ||
      !("result" in result) ||
      result.result !== 1
    )
      throw new CustomerDenied(429);
    attempted = true;
    const reply = submission.success
      ? await submitInquiry(config, request, submission.data)
      : await confirmInquiry(config, request, confirmation!);
    return privateJson(
      reply,
      reply.state === "unknown" ? 503 : reply.state === "denied" ? 409 : 200,
    );
  } catch (error) {
    return privateJson(
      { state: attempted ? "unknown" : "denied" },
      attempted ? 503 : error instanceof CustomerDenied ? error.status : 503,
    );
  }
}
