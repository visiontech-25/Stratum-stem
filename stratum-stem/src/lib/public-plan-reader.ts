import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { z } from "zod";
import { readFoundationConfiguration } from "./configuration";
import { publicPlan, publicPlanEnabled, type PublicPlanResult } from "./public-plan-contract";

/** Reads only current-terms published plan snapshots using the public publishable key.
 * @returns Actual ordered plans, honest empty, disabled or unavailable; no payment availability claim.
 * @remarks Fixed RPC, no Auth cookies/private database key/provider call. Six-second deadline,
 * 4 MiB byte ceiling and max100 plans bound the response; no cache or visitor-selected feed.
 */
export async function readPublishedPlans(): Promise<PublicPlanResult> {
  if (!publicPlanEnabled(runtimeEnvironment())) return { state: "disabled" };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined;
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 6000);
  let rejectCancellation!: (reason: Error) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancellation = reject;
  });
  controller.signal.addEventListener(
    "abort",
    () => rejectCancellation(new Error("Pricing projection deadline.")),
    { once: true },
  );
  const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, cancelled]);
  try {
    const foundation = readFoundationConfiguration(runtimeEnvironment());
    if (foundation.state !== "configured") return { state: "disabled" };
    const pending = fetch(`${foundation.supabaseUrl}/rest/v1/rpc/read_published_plans`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
      headers: {
        apikey: foundation.publishableKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: "{}",
    });
    void pending.then(
      (late) => {
        if (controller.signal.aborted && late.body) void late.body.cancel().catch(() => undefined);
      },
      () => undefined,
    );
    response = await wait(pending);
    if (
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      !response.body
    )
      throw new Error("Pricing projection unavailable.");
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 4000000))
      throw new Error("Pricing projection too large.");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await wait(reader.read());
      if (controller.signal.aborted) throw new Error("Pricing projection interrupted.");
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 4000000) throw new Error("Pricing projection too large.");
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const plans = z
      .array(publicPlan)
      .max(100)
      .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (
      controller.signal.aborted ||
      new Set(plans.map((plan) => plan.publicId)).size !== plans.length
    )
      throw new Error("Invalid published plans.");
    return { state: "published", plans };
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        /* Cleanup is not price/publication evidence. */
      }
    } else if (response?.body) void response.body.cancel().catch(() => undefined);
    controller.abort();
    void cancelled.catch(() => undefined);
  }
}
