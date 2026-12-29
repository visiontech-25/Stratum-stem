import { createHmac } from "node:crypto";
import { z } from "zod";
import reviews from "../src/lib/runtime-reviews.json" with { type: "json" };

const referenceSchema = z.string().regex(/^pay_[a-f0-9]{48}$/);
const replySchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("evidence_recorded"),
    reference: referenceSchema,
    attemptId: z.string().uuid(),
    delivery: z.literal("provider_accepted"),
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);

/** Explicit one-receipt operator entry: pnpm billing:dispatch --dispatch <payment-reference>.
 * Accepts only a canonical retained payment reference, never a recipient, message or URL.
 * Reads APP_ORIGIN and BILLING_DELIVERY_KEY from the environment and billing decisions from runtime-reviews.json.
 * Sends one expiring HMAC invocation to the fixed admin path. Native claim selects the
 * previously authorized verified recipient/template and commits before provider work.
 * No database/provider credentials, env-file loading, scheduler, queue drain or retry.
 * An interrupted dispatch is unknown; provider acceptance never proves inbox delivery.
 * This is application tooling, not a test or SQL installation helper.
 */
async function main() {
  if (
    process.argv.length !== 4 ||
    process.argv[2] !== "--dispatch" ||
    !referenceSchema.safeParse(process.argv[3]).success
  ) {
    console.log(
      "Usage: pnpm billing:dispatch --dispatch <pay_reference>. Sends one already-authorized receipt through the fixed admin sender; never retries.",
    );
    process.exitCode = 2;
    return;
  }
  let dispatched = false;
  try {
    if (
      [
        "BILLING_DELIVERY_SQL_REVIEWED",
        "BILLING_DELIVERY_PROCESS_ISOLATION_REVIEWED",
        "BILLING_DELIVERY_DISPATCH_REVIEWED",
        "BILLING_EMAIL_REVIEWED",
        "BILLING_SENDER_DOMAIN_REVIEWED",
        "BILLING_SENDER_ALIGNMENT_REVIEWED",
        "BILLING_FREE_EMAIL_REVIEWED",
        "BILLING_DELIVERY_BUDGET_REVIEWED",
        "BILLING_RECEIPT_PREFERENCES_REVIEWED",
        "BILLING_BREVO_CONTRACT_REVIEWED",
        "BILLING_DELIVERY_EVIDENCE_SQL_REVIEWED",
        "BILLING_PROVIDER_CORRELATION_REVIEWED",
      ].some((key) => reviews[key] !== true)
    )
      throw new Error("Not configured.");
    const origin = z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value);
        return (
          value === url.origin &&
          url.protocol === "https:" &&
          !url.port &&
          !url.username &&
          !url.password &&
          url.hostname.includes(".")
        );
      })
      .parse(process.env.APP_ORIGIN);
    const key = z
      .string()
      .regex(/^[A-Za-z0-9_-]{43,128}$/)
      .parse(process.env.BILLING_DELIVERY_KEY);
    const reference = referenceSchema.parse(process.argv[3]),
      expiresAt = Date.now() + 60000;
    const body = JSON.stringify({ reference, expiresAt });
    const signature = createHmac("sha256", key)
      .update("stratum-billing-receipt-v1:")
      .update(body)
      .digest("hex");
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 45000);
    let rejectCancellation;
    const cancelled = new Promise((_, reject) => {
      rejectCancellation = reject;
    });
    const abort = () => rejectCancellation(new Error("Interrupted."));
    const interrupt = () => controller.abort();
    const wait = (work) => Promise.race([work, cancelled]);
    controller.signal.addEventListener("abort", abort, { once: true });
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    let response;
    try {
      dispatched = true;
      const pending = fetch(`${origin}/v1/billing-delivery`, {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-billing-delivery": signature,
        },
        body,
      });
      void pending.then(
        (late) => {
          if (controller.signal.aborted && late.body)
            void late.body.cancel().catch(() => undefined);
        },
        () => undefined,
      );
      response = await wait(pending);
      const declared = response.headers.get("content-length");
      if (
        response.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        !response.body ||
        (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 4096))
      )
        throw new Error("Invalid receipt.");
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          if (controller.signal.aborted) throw new Error("Interrupted.");
          const part = await wait(reader.read());
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 4096) throw new Error("Oversized receipt.");
          chunks.push(part.value);
        }
      } finally {
        void reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {
          /* Never log raw content. */
        }
      }
      const reply = replySchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))),
      );
      if (
        controller.signal.aborted ||
        Date.now() >= expiresAt ||
        (reply.state === "evidence_recorded" && reply.reference !== reference)
      )
        throw new Error("Mismatched receipt.");
      if (
        (reply.state === "evidence_recorded" && response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503) ||
        (reply.state === "denied" && ![400, 403, 409, 413, 429, 503].includes(response.status))
      )
        throw new Error("Wrong receipt status.");
      if (reply.state === "evidence_recorded")
        console.log(
          "Durable receipt provider-acceptance evidence recorded. Destination/inbox delivery is not verified; no resend was attempted.",
        );
      else {
        console.log(
          reply.state === "unknown"
            ? "Billing invocation outcome unknown. Inspect retained evidence; do not resend."
            : "Billing invocation denied. No sending is acknowledged; denial never clears a prior attempt.",
        );
        process.exitCode = 1;
      }
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", abort);
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
      if (response?.body && !response.body.locked)
        void response.body.cancel().catch(() => undefined);
      controller.abort();
      void cancelled.catch(() => undefined);
    }
  } catch {
    console.error(
      dispatched
        ? "Billing invocation outcome unknown. No retry was attempted; inspect retained evidence before further action."
        : "Billing dispatch unavailable. Existing reviews, HTTPS admin origin and narrow delivery key are required; no request was sent.",
    );
    process.exitCode = 1;
  }
}

await main();
