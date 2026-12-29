import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { readFoundationConfiguration } from "./configuration";
import { z } from "zod";
import {
  publicMediaConfiguration,
  publicMediaDestination,
  publicMediaItem,
  publicMediaSource,
  type PublicMediaResult,
} from "./public-media-contract";

/** Reads only the fixed published projection with a publishable key; never Auth cookies or private rows.
 * @param destination Exact feed identifier; no URL/table/RPC choice from visitors.
 * @returns Distinct disabled, unavailable or actual published (possibly empty) result.
 * @remarks No cached results, provider fetches, arbitrary previews, database password or service key.
 */
export async function readPublishedMedia(
  destination: z.infer<typeof publicMediaDestination>,
): Promise<PublicMediaResult> {
  publicMediaDestination.parse(destination);
  const media = publicMediaConfiguration(runtimeEnvironment());
  if (!media) return { state: "disabled" };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let rejectCancellation!: (reason: Error) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancellation = reject;
  });
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 6000);
  controller.signal.addEventListener(
    "abort",
    () => rejectCancellation(new Error("Projection deadline.")),
    { once: true },
  );
  const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, cancelled]);
  try {
    const foundation = readFoundationConfiguration(runtimeEnvironment());
    if (foundation.state !== "configured") return { state: "disabled" };
    const pending = fetch(`${foundation.supabaseUrl}/rest/v1/rpc/read_published_media`, {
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
    const response = await wait(pending);
    if (
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      !response.body
    )
      throw new Error("Projection unavailable.");
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > 4000000))
      throw new Error("Projection too large.");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await wait(reader.read());
      if (controller.signal.aborted) throw new Error("Projection interrupted.");
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 4000000) throw new Error("Projection too large.");
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const items = z
      .array(publicMediaItem)
      .max(600)
      .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    for (const item of items) publicMediaSource(item, media.imageHosts);
    if (
      controller.signal.aborted ||
      new Set(items.map((item) => item.publicId)).size !== items.length ||
      items.some(
        (item, index) =>
          index > 0 &&
          (item.position < items[index - 1].position ||
            (item.position === items[index - 1].position &&
              item.publicId <= items[index - 1].publicId)),
      )
    )
      throw new Error("Invalid media identity/order.");
    return { state: "published", items };
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        /* Cleanup supplies no publication evidence. */
      }
    }
    controller.abort();
    void cancelled.catch(() => undefined);
  }
}
