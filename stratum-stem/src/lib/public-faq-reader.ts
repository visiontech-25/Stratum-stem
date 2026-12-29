import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { z } from "zod";
import { readFoundationConfiguration } from "./configuration";
import {
  publicFaq,
  publicFaqDestination,
  publicFaqEnabled,
  type PublicFaqDestination,
  type PublicFaqResult,
} from "./public-faq-contract";

/** Reads published-only FAQs at one fixed destination with the publishable key, never private authority.
 * @param destination Exact Home or Academy FAQ feed; invalid values fail closed before fetching.
 * @returns Ordered real records or distinct empty/disabled/unavailable state; no review metadata or cookies.
 * @remarks Fixed RPC, no-store, six-second total deadline and 4,000,000-byte/max100 bounds.
 * @example await readPublishedFaqs("home.faq")
 */
export async function readPublishedFaqs(
  destination: PublicFaqDestination,
): Promise<PublicFaqResult> {
  if (
    !publicFaqEnabled(runtimeEnvironment()) ||
    !publicFaqDestination.safeParse(destination).success
  )
    return { state: "disabled" };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined;
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 6000);
  let rejectCancellation!: (reason: Error) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancellation = reject;
  });
  controller.signal.addEventListener(
    "abort",
    () => rejectCancellation(new Error("FAQ projection deadline.")),
    { once: true },
  );
  const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, cancelled]);
  try {
    const foundation = readFoundationConfiguration(runtimeEnvironment());
    if (foundation.state !== "configured") return { state: "disabled" };
    const pending = fetch(`${foundation.supabaseUrl}/rest/v1/rpc/read_published_faq`, {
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
      body: JSON.stringify({ p_destination: destination }),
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
      throw new Error("FAQ projection unavailable.");
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 4000000))
      throw new Error("FAQ projection too large.");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await wait(reader.read());
      if (controller.signal.aborted) throw new Error("FAQ projection interrupted.");
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 4000000) throw new Error("FAQ projection too large.");
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const faqs = z
      .array(publicFaq)
      .max(100)
      .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (
      new Set(faqs.map((faq) => faq.publicId)).size !== faqs.length ||
      faqs.some((faq) => faq.fields.destination !== destination)
    )
      throw new Error("Wrong FAQ projection.");
    return { state: "published", faqs };
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        /* Cleanup is not publication evidence. */
      }
    } else if (response?.body) void response.body.cancel().catch(() => undefined);
    controller.abort();
    void cancelled.catch(() => undefined);
  }
}
