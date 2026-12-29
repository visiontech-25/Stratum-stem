import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import reviews from "../src/lib/runtime-reviews.json" with { type: "json" };

const uuid = z.string().uuid();
const tags = z
  .array(z.enum(["courses", "plans", "portfolio", "settings", "team", "faqs"]))
  .min(1)
  .max(6)
  .refine(
    (values) =>
      new Set(values).size === values.length && values.join(",") === [...values].sort().join(","),
  );
const replySchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("idle") }),
  z.strictObject({
    state: z.literal("lease_unknown"),
    id: uuid,
    attemptId: uuid,
    exhausted: z.boolean(),
  }),
  z.strictObject({
    state: z.literal("evidence_recorded"),
    id: uuid,
    attemptId: uuid,
    outcome: z.enum(["unknown", "invalidation_requested"]),
    exhausted: z.boolean(),
    tags,
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);

/** Explicit cache-only operator entry: node scripts/dispatch-cache.mjs --dispatch.
 * Reads APP_ORIGIN and CACHE_DELIVERY_KEY from the environment and delivery/budget decisions from runtime-reviews.json.
 * Sends one expiring HMAC invocation to the fixed admin path. No database/public revalidation
 * secret, arbitrary URL arguments, scheduler, queue loop or automatic retry. Any interrupted
 * dispatched request is unknown; a successful receipt never proves a visitor refreshed.
 * This file is application tooling, not a test or a SQL installation helper.
 */
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== "--dispatch") {
    console.log(
      "Usage: pnpm cache:dispatch --dispatch. Configure the existing admin origin and narrow delivery key privately; sends one cache-only invocation, never a queue drain.",
    );
    process.exitCode = 2;
    return;
  }
  let dispatched = false;
  try {
    if (
      ["CACHE_DELIVERY_REVIEWED", "CACHE_DELIVERY_FREE_BUDGET_REVIEWED"].some(
        (key) => reviews[key] !== true,
      )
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
      .parse(process.env.CACHE_DELIVERY_KEY);
    const attemptId = randomUUID(),
      expiresAt = Date.now() + 60000;
    const body = JSON.stringify({ attemptId, expiresAt });
    const signature = createHmac("sha256", key)
      .update("stratum-cache-invalidation-v1:")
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
      const pending = fetch(`${origin}/v1/cache-invalidation`, {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-cache-delivery": signature,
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
        (reply.state === "evidence_recorded" &&
          (reply.attemptId !== attemptId || (reply.exhausted && reply.outcome !== "unknown")))
      )
        throw new Error("Mismatched receipt.");
      if (
        (["idle", "lease_unknown", "evidence_recorded"].includes(reply.state) &&
          response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503) ||
        (reply.state === "denied" && ![400, 403, 409, 413, 429, 503].includes(response.status))
      )
        throw new Error("Wrong receipt status.");
      if (reply.state === "idle")
        console.log("No due cache work was claimed. Pending or exhausted work may still exist.");
      else if (reply.state === "lease_unknown") {
        console.log(
          reply.exhausted
            ? "Expired cache lease recorded unknown; attempts exhausted. No new delivery attempted."
            : "Expired cache lease recorded unknown. A later due invocation may retry; no new delivery attempted.",
        );
        process.exitCode = 1;
      } else if (reply.state === "evidence_recorded") {
        console.log(
          reply.outcome === "invalidation_requested"
            ? "Durable invalidation-request evidence recorded. Visitor refresh is not verified."
            : reply.exhausted
              ? "Cache delivery recorded unknown; attempts exhausted. No automatic retry."
              : "Cache delivery recorded unknown. No automatic retry; later due invocation only.",
        );
        if (reply.outcome === "unknown") process.exitCode = 1;
      } else {
        console.log(
          reply.state === "unknown"
            ? "Cache invocation outcome unknown. Do not immediately repeat it."
            : "Cache invocation denied. No delivery is acknowledged.",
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
        ? "Cache invocation outcome unknown. No retry was attempted; inspect durable evidence before further action."
        : "Cache dispatch unavailable. Existing reviews, HTTPS admin origin and narrow delivery key are required; no request was sent.",
    );
    process.exitCode = 1;
  }
}

await main();
